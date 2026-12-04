package auth

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/google/uuid"

	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
)

// ErrPasskeyFailed is returned when a WebAuthn ceremony cannot be completed.
var ErrPasskeyFailed = errors.New("auth: passkey verification failed")

// waUser adapts a user and their stored passkeys to webauthn.User.
type waUser struct {
	u     dbq.User
	creds []webauthn.Credential
}

func (w *waUser) WebAuthnID() []byte                         { return w.u.WebauthnHandle }
func (w *waUser) WebAuthnName() string                       { return w.u.Username }
func (w *waUser) WebAuthnDisplayName() string                { return w.u.Name }
func (w *waUser) WebAuthnCredentials() []webauthn.Credential { return w.creds }

func (s *Service) loadWAUser(ctx context.Context, u dbq.User) (*waUser, []dbq.Passkey, error) {
	rows, err := s.q.ListPasskeys(ctx, u.ID)
	if err != nil {
		return nil, nil, err
	}
	w := &waUser{u: u}
	for _, r := range rows {
		var c webauthn.Credential
		if err := json.Unmarshal([]byte(r.CredentialJson), &c); err != nil {
			return nil, nil, err
		}
		w.creds = append(w.creds, c)
	}
	return w, rows, nil
}

func (s *Service) saveCeremony(ctx context.Context, userID, kind string, sd *webauthn.SessionData) (string, error) {
	raw, err := json.Marshal(sd)
	if err != nil {
		return "", err
	}
	token, hash := NewToken()
	uid := sql.NullString{String: userID, Valid: userID != ""}
	err = s.q.CreateCeremony(ctx, dbq.CreateCeremonyParams{
		TokenHash: hash, UserID: uid, Kind: kind, SessionJson: string(raw),
		ExpiresAt: s.nowMs() + ceremonyTTL.Milliseconds(),
	})
	return token, err
}

func (s *Service) takeCeremony(ctx context.Context, token, kind string) (dbq.WebauthnCeremony, webauthn.SessionData, error) {
	var sd webauthn.SessionData
	if token == "" || len(token) > 128 {
		return dbq.WebauthnCeremony{}, sd, ErrPasskeyFailed
	}
	c, err := s.q.TakeCeremony(ctx, dbq.TakeCeremonyParams{TokenHash: HashToken(token), Kind: kind, ExpiresAt: s.nowMs()})
	if errors.Is(err, sql.ErrNoRows) {
		return c, sd, ErrPasskeyFailed
	}
	if err != nil {
		return c, sd, err
	}
	if err := json.Unmarshal([]byte(c.SessionJson), &sd); err != nil {
		return c, sd, err
	}
	return c, sd, nil
}

// BeginPasskeyRegistration starts adding a passkey to a signed-in account.
// It returns the creation options for navigator.credentials.create and a
// ceremony token for the follow-up call.
func (s *Service) BeginPasskeyRegistration(ctx context.Context, u dbq.User) (*protocol.CredentialCreation, string, error) {
	w, _, err := s.loadWAUser(ctx, u)
	if err != nil {
		return nil, "", err
	}
	exclude := make([]protocol.CredentialDescriptor, len(w.creds))
	for i, c := range w.creds {
		exclude[i] = c.Descriptor()
	}
	opts, sd, err := s.wa.BeginRegistration(w,
		webauthn.WithResidentKeyRequirement(protocol.ResidentKeyRequirementRequired),
		webauthn.WithExclusions(exclude),
	)
	if err != nil {
		return nil, "", err
	}
	token, err := s.saveCeremony(ctx, u.ID, "register", sd)
	return opts, token, err
}

// FinishPasskeyRegistration verifies the authenticator response in r's body
// and stores the new passkey.
func (s *Service) FinishPasskeyRegistration(ctx context.Context, u dbq.User, ceremonyToken, name string, r *http.Request) (dbq.Passkey, error) {
	c, sd, err := s.takeCeremony(ctx, ceremonyToken, "register")
	if err != nil {
		return dbq.Passkey{}, err
	}
	if !c.UserID.Valid || c.UserID.String != u.ID {
		return dbq.Passkey{}, ErrPasskeyFailed
	}
	w, _, err := s.loadWAUser(ctx, u)
	if err != nil {
		return dbq.Passkey{}, err
	}
	cred, err := s.wa.FinishRegistration(w, sd, r)
	if err != nil {
		s.log.Info("passkey registration rejected", "err", err)
		return dbq.Passkey{}, ErrPasskeyFailed
	}
	raw, err := json.Marshal(cred)
	if err != nil {
		return dbq.Passkey{}, err
	}
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > 64 {
		name = "Passkey"
	}
	p := dbq.CreatePasskeyParams{
		ID: uuid.Must(uuid.NewV7()).String(), UserID: u.ID, CredentialID: cred.ID,
		CredentialJson: string(raw), Name: name, CreatedAt: s.nowMs(),
	}
	if err := s.q.CreatePasskey(ctx, p); err != nil {
		return dbq.Passkey{}, err
	}
	return dbq.Passkey{ID: p.ID, UserID: p.UserID, CredentialID: p.CredentialID, Name: p.Name, CreatedAt: p.CreatedAt}, nil
}

// BeginPasskeyLogin starts a usernameless (discoverable credential) sign-in.
func (s *Service) BeginPasskeyLogin(ctx context.Context) (*protocol.CredentialAssertion, string, error) {
	opts, sd, err := s.wa.BeginDiscoverableLogin(webauthn.WithUserVerification(protocol.VerificationPreferred))
	if err != nil {
		return nil, "", err
	}
	token, err := s.saveCeremony(ctx, "", "login", sd)
	return opts, token, err
}

// FinishPasskeyLogin verifies the assertion in r's body and returns the user.
func (s *Service) FinishPasskeyLogin(ctx context.Context, ceremonyToken string, r *http.Request) (dbq.User, error) {
	_, sd, err := s.takeCeremony(ctx, ceremonyToken, "login")
	if err != nil {
		return dbq.User{}, err
	}
	var found *waUser
	var rows []dbq.Passkey
	handler := func(rawID, userHandle []byte) (webauthn.User, error) {
		u, err := s.q.GetUserByWebAuthnHandle(ctx, userHandle)
		if err != nil {
			return nil, ErrPasskeyFailed
		}
		w, rs, err := s.loadWAUser(ctx, u)
		if err != nil {
			return nil, err
		}
		found, rows = w, rs
		return w, nil
	}
	_, cred, err := s.wa.FinishPasskeyLogin(handler, sd, r)
	if err != nil || found == nil {
		s.log.Info("passkey login rejected", "err", err)
		return dbq.User{}, ErrPasskeyFailed
	}
	for _, row := range rows {
		if string(row.CredentialID) == string(cred.ID) {
			raw, err := json.Marshal(cred) // carries the updated sign counter
			if err != nil {
				return dbq.User{}, err
			}
			if err := s.q.UpdatePasskeyUse(ctx, dbq.UpdatePasskeyUseParams{
				CredentialJson: string(raw), LastUsedAt: sql.NullInt64{Int64: s.nowMs(), Valid: true}, ID: row.ID,
			}); err != nil {
				return dbq.User{}, err
			}
		}
	}
	return found.u, nil
}

// ListPasskeys returns a user's passkeys.
func (s *Service) ListPasskeys(ctx context.Context, userID string) ([]dbq.Passkey, error) {
	return s.q.ListPasskeys(ctx, userID)
}

// DeletePasskey removes a passkey unless it is the account's only way to
// sign in (no password, no email, no other passkey).
func (s *Service) DeletePasskey(ctx context.Context, u dbq.User, id string) error {
	rows, err := s.q.ListPasskeys(ctx, u.ID)
	if err != nil {
		return err
	}
	if len(rows) <= 1 && !u.PasswordHash.Valid && !u.Email.Valid {
		return ErrLastSignInMethod
	}
	n, err := s.q.DeletePasskey(ctx, dbq.DeletePasskeyParams{ID: id, UserID: u.ID})
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrNotFound
	}
	return nil
}
