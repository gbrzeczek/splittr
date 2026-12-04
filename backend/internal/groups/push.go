package groups

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
)

// MaxPushMutations caps one push request.
const MaxPushMutations = 100

// Mutation is one queued client write from the outbox.
type Mutation struct {
	MutationID string `json:"mutation_id"`
	EntityType string `json:"entity_type"`
	EntityID   string `json:"entity_id"`
	Op         string `json:"op"` // create | update | delete | restore
	// BaseVersion is the entity version the client edited (0 for creates).
	// A lower version than the server's means someone else changed it in
	// the meantime: the write still wins (last write wins) and the
	// overwritten state stays in the audit log.
	BaseVersion int64           `json:"base_version"`
	Payload     json.RawMessage `json:"payload"`
}

// Result statuses.
const (
	StatusApplied   = "applied"
	StatusDuplicate = "duplicate" // already applied earlier (same mutation_id)
	StatusRejected  = "rejected"  // invalid or not allowed; nothing changed
)

// ResultError explains a rejected mutation.
type ResultError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Field   string `json:"field,omitempty"`
}

// Conflict reports that an applied write overwrote someone else's newer
// change. Their version is preserved in the audit log.
type Conflict struct {
	By string `json:"by"` // display name of whoever made the overwritten change
}

// Result is the outcome of one mutation. Entity is the server's current
// state of the entity as the caller may see it (null when it doesn't exist
// or is no longer visible), so clients can reconcile their local copy.
type Result struct {
	MutationID string          `json:"mutation_id"`
	EntityType string          `json:"entity_type"`
	EntityID   string          `json:"entity_id"`
	Status     string          `json:"status"`
	Seq        int64           `json:"seq,omitempty"`
	Error      *ResultError    `json:"error,omitempty"`
	Conflict   *Conflict       `json:"conflict,omitempty"`
	Entity     json.RawMessage `json:"entity"`
}

// Push applies outbox mutations in order inside one transaction. Each
// mutation is idempotent by mutation_id and isolated in a savepoint, so a
// rejected mutation does not affect the others.
func (s *Service) Push(ctx context.Context, user dbq.User, muts []Mutation) ([]Result, error) {
	var n notifications
	results := make([]Result, 0, len(muts))
	err := s.tx(ctx, func(tx *sql.Tx, q *dbq.Queries) error {
		for _, m := range muts {
			r, err := s.pushOne(ctx, tx, q, user, m, &n)
			if err != nil {
				return err
			}
			results = append(results, r)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	s.flush(&n)
	return results, nil
}

func (s *Service) pushOne(ctx context.Context, tx *sql.Tx, q *dbq.Queries, user dbq.User, m Mutation, n *notifications) (Result, error) {
	res := Result{MutationID: m.MutationID, EntityType: m.EntityType, EntityID: m.EntityID}
	reject := func(e *Error) (Result, error) {
		res.Status = StatusRejected
		res.Error = &ResultError{Code: e.Code, Message: e.Message, Field: e.Field}
		var err error
		res.Entity, err = s.visibleEntity(ctx, q, user.ID, m.EntityType, m.EntityID)
		return res, err
	}
	if !validClientID(m.MutationID) {
		return reject(&Error{400, "invalid_mutation", "mutation_id must be a UUIDv7.", ""})
	}

	// Idempotency: a mutation id seen before is acknowledged, not re-applied.
	prev, err := q.GetSyncLogByMutation(ctx, optStr(m.MutationID))
	if err == nil {
		if prev.ActorUserID.String != user.ID || prev.EntityID != m.EntityID {
			return reject(&Error{409, "invalid_mutation", "This mutation id was already used.", ""})
		}
		res.Status, res.Seq = StatusDuplicate, prev.Seq
		res.Entity, err = s.visibleEntity(ctx, q, user.ID, m.EntityType, m.EntityID)
		return res, err
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return res, err
	}

	if _, err := tx.ExecContext(ctx, "SAVEPOINT mutation"); err != nil {
		return res, err
	}
	seq, conflict, err := s.apply(ctx, q, user, m, n)
	var ge *Error
	if errors.As(err, &ge) {
		if _, err := tx.ExecContext(ctx, "ROLLBACK TO mutation"); err != nil {
			return res, err
		}
		if _, err := tx.ExecContext(ctx, "RELEASE mutation"); err != nil {
			return res, err
		}
		return reject(ge)
	}
	if err != nil {
		return res, err
	}
	if _, err := tx.ExecContext(ctx, "RELEASE mutation"); err != nil {
		return res, err
	}
	res.Status, res.Seq, res.Conflict = StatusApplied, seq, conflict
	res.Entity, err = s.visibleEntity(ctx, q, user.ID, m.EntityType, m.EntityID)
	return res, err
}

// decodePayload strictly decodes a mutation payload ({} when empty).
func decodePayload(raw json.RawMessage, v any) error {
	if len(bytes.TrimSpace(raw)) == 0 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		raw = json.RawMessage("{}")
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return &Error{400, "bad_payload", "The mutation payload is not valid.", ""}
	}
	return nil
}

func (s *Service) apply(ctx context.Context, q *dbq.Queries, user dbq.User, m Mutation, n *notifications) (int64, *Conflict, error) {
	switch m.EntityType + "/" + m.Op {
	case EntityGroup + "/create":
		seq, err := s.createGroup(ctx, q, user, m, n)
		return seq, nil, err
	case EntityGroup + "/update":
		return s.updateGroup(ctx, q, user, m, n)
	case EntityGroup + "/delete", EntityGroup + "/restore":
		return s.deleteGroup(ctx, q, user, m, n)
	case EntityMember + "/create":
		seq, err := s.createMember(ctx, q, user, m, n)
		return seq, nil, err
	case EntityMember + "/update":
		return s.updateMember(ctx, q, user, m, n)
	case EntityMember + "/delete":
		return s.deleteMember(ctx, q, user, m, n)
	case EntityExpense + "/create":
		seq, err := s.createExpense(ctx, q, user, m, n)
		return seq, nil, err
	case EntityExpense + "/update":
		return s.updateExpense(ctx, q, user, m, n)
	case EntityExpense + "/delete", EntityExpense + "/restore":
		return s.deleteExpense(ctx, q, user, m, n)
	case EntitySettlement + "/create":
		seq, err := s.createSettlement(ctx, q, user, m, n)
		return seq, nil, err
	case EntitySettlement + "/update":
		return s.updateSettlement(ctx, q, user, m, n)
	case EntitySettlement + "/delete", EntitySettlement + "/restore":
		return s.deleteSettlement(ctx, q, user, m, n)
	case EntityCategory + "/create":
		seq, err := s.createCategory(ctx, q, user, m, n)
		return seq, nil, err
	case EntityCategory + "/update":
		return s.updateCategory(ctx, q, user, m, n)
	case EntityCategory + "/delete", EntityCategory + "/restore":
		return s.deleteCategory(ctx, q, user, m, n)
	case EntityRecurring + "/create":
		seq, err := s.createRecurring(ctx, q, user, m, n)
		return seq, nil, err
	case EntityRecurring + "/update":
		return s.updateRecurring(ctx, q, user, m, n)
	case EntityRecurring + "/delete", EntityRecurring + "/restore":
		return s.deleteRecurring(ctx, q, user, m, n)
	case EntityPrefs + "/update":
		return s.updatePrefs(ctx, q, user, m, n)
	case EntityAttachment + "/delete", EntityAttachment + "/restore":
		// Attachments are created by uploading the image (see AddAttachment).
		return s.deleteAttachment(ctx, q, user, m, n)
	}
	return 0, nil, &Error{400, "unsupported", "Unsupported entity type or operation.", ""}
}

// conflictWith reports an overwrite when the client edited an older version
// than the current one and the newer change came from someone else.
func (s *Service) conflictWith(ctx context.Context, q *dbq.Queries, user dbq.User, m Mutation, current int64) (*Conflict, error) {
	if m.BaseVersion <= 0 || m.BaseVersion >= current {
		return nil, nil
	}
	actor, err := q.LastAuditActor(ctx, m.EntityID)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && (!actor.Valid || actor.String == user.ID)) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	name, err := q.GetUserName(ctx, actor.String)
	if err != nil {
		return nil, err
	}
	return &Conflict{By: name}, nil
}

func ns(p *string) sql.NullString {
	if p == nil {
		return sql.NullString{}
	}
	return sql.NullString{String: *p, Valid: true}
}

// checkSplitMembers verifies default split participants belong to the group.
func checkSplitMembers(ctx context.Context, q *dbq.Queries, groupID string, ids []string) error {
	if len(ids) == 0 {
		return nil
	}
	members, err := q.ListMembers(ctx, groupID)
	if err != nil {
		return err
	}
	ok := map[string]bool{}
	for _, mem := range members {
		if !mem.DeletedAt.Valid {
			ok[mem.ID] = true
		}
	}
	for _, id := range ids {
		if !ok[id] {
			return fieldErr("default_split_member_ids", "invalid", "Default participants must be members of the group.")
		}
	}
	return nil
}

func (s *Service) createGroup(ctx context.Context, q *dbq.Queries, user dbq.User, m Mutation, n *notifications) (int64, error) {
	var p struct {
		Name                  string   `json:"name"`
		Kind                  string   `json:"kind"`
		DefaultCurrency       string   `json:"default_currency"`
		TripStartDate         *string  `json:"trip_start_date"`
		TripEndDate           *string  `json:"trip_end_date"`
		DefaultSplitMemberIDs []string `json:"default_split_member_ids"`
		OwnerMemberID         string   `json:"owner_member_id"`
	}
	if err := decodePayload(m.Payload, &p); err != nil {
		return 0, err
	}
	if !validClientID(m.EntityID) || !validClientID(p.OwnerMemberID) || m.EntityID == p.OwnerMemberID {
		return 0, &Error{400, "invalid_id", "Ids must be distinct UUIDv7s.", ""}
	}
	if exists, err := q.GroupExists(ctx, m.EntityID); err != nil || exists {
		if err != nil {
			return 0, err
		}
		return 0, &Error{409, "exists", "This group already exists.", ""}
	}
	if exists, err := q.MemberExists(ctx, p.OwnerMemberID); err != nil || exists {
		if err != nil {
			return 0, err
		}
		return 0, &Error{409, "exists", "This member already exists.", ""}
	}
	f := groupFields{name: p.Name, kind: p.Kind, currency: p.DefaultCurrency, start: p.TripStartDate, end: p.TripEndDate, defaultSplit: p.DefaultSplitMemberIDs}
	if err := f.validate(); err != nil {
		return 0, err
	}
	for _, id := range f.defaultSplit {
		if id != p.OwnerMemberID {
			return 0, fieldErr("default_split_member_ids", "invalid", "Default participants must be members of the group.")
		}
	}
	split, _ := json.Marshal(f.defaultSplit)
	now := s.nowMs()
	if err := q.CreateGroup(ctx, dbq.CreateGroupParams{
		ID: m.EntityID, Name: f.name, Kind: f.kind, DefaultCurrency: f.currency,
		TripStartDate: ns(f.start), TripEndDate: ns(f.end), DefaultSplitMemberIdsJson: string(split),
		CreatedBy: user.ID, CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		return 0, err
	}
	if err := q.CreateMember(ctx, dbq.CreateMemberParams{
		ID: p.OwnerMemberID, GroupID: m.EntityID, UserID: optStr(user.ID), DisplayName: user.Name,
		Role: RoleOwner, JoinedAt: now, UpdatedAt: now,
	}); err != nil {
		return 0, err
	}
	g, err := q.GetGroup(ctx, m.EntityID)
	if err != nil {
		return 0, err
	}
	mem, err := q.GetMember(ctx, p.OwnerMemberID)
	if err != nil {
		return 0, err
	}
	if _, err := record(ctx, q, now, change{
		groupID: g.ID, entityType: EntityGroup, entityID: g.ID, action: ActionCreate,
		actor: user.ID, after: toGroup(g), mutationID: m.MutationID,
	}); err != nil {
		return 0, err
	}
	seq, err := record(ctx, q, now, change{
		groupID: g.ID, entityType: EntityMember, entityID: mem.ID, action: ActionCreate,
		actor: user.ID, after: toMember(mem, ""),
	})
	if err != nil {
		return 0, err
	}
	n.add(g.ID, seq)
	return seq, nil
}

func (s *Service) updateGroup(ctx context.Context, q *dbq.Queries, user dbq.User, m Mutation, n *notifications) (int64, *Conflict, error) {
	var p struct {
		Name                  opt[string]   `json:"name"`
		Kind                  opt[string]   `json:"kind"`
		DefaultCurrency       opt[string]   `json:"default_currency"`
		TripStartDate         opt[*string]  `json:"trip_start_date"`
		TripEndDate           opt[*string]  `json:"trip_end_date"`
		DefaultSplitMemberIDs opt[[]string] `json:"default_split_member_ids"`
	}
	if err := decodePayload(m.Payload, &p); err != nil {
		return 0, nil, err
	}
	g, _, err := activeMembership(ctx, q, m.EntityID, user.ID)
	if err != nil {
		return 0, nil, err
	}
	if g.DeletedAt.Valid {
		return 0, nil, &Error{409, "deleted", "This group was deleted.", ""}
	}
	before := toGroup(g)
	f := groupFields{name: g.Name, kind: g.Kind, currency: g.DefaultCurrency, start: before.TripStartDate, end: before.TripEndDate, defaultSplit: before.DefaultSplitMemberIDs}
	if p.Name.Set {
		f.name = p.Name.Val
	}
	if p.Kind.Set {
		f.kind = p.Kind.Val
	}
	if p.DefaultCurrency.Set {
		f.currency = p.DefaultCurrency.Val
	}
	if p.TripStartDate.Set {
		f.start = p.TripStartDate.Val
	}
	if p.TripEndDate.Set {
		f.end = p.TripEndDate.Val
	}
	if p.DefaultSplitMemberIDs.Set {
		f.defaultSplit = p.DefaultSplitMemberIDs.Val
	}
	if err := f.validate(); err != nil {
		return 0, nil, err
	}
	// The currency may change at any time: existing expenses and payments
	// keep the currency they were counted in, and balances are kept per
	// currency.
	if p.DefaultSplitMemberIDs.Set {
		if err := checkSplitMembers(ctx, q, g.ID, f.defaultSplit); err != nil {
			return 0, nil, err
		}
	}
	conflict, err := s.conflictWith(ctx, q, user, m, g.Version)
	if err != nil {
		return 0, nil, err
	}
	split, _ := json.Marshal(f.defaultSplit)
	now := s.nowMs()
	if err := q.UpdateGroup(ctx, dbq.UpdateGroupParams{
		Name: f.name, Kind: f.kind, DefaultCurrency: f.currency, TripStartDate: ns(f.start), TripEndDate: ns(f.end),
		DefaultSplitMemberIdsJson: string(split), UpdatedAt: now, ID: g.ID,
	}); err != nil {
		return 0, nil, err
	}
	after, err := q.GetGroup(ctx, g.ID)
	if err != nil {
		return 0, nil, err
	}
	seq, err := record(ctx, q, now, change{
		groupID: g.ID, entityType: EntityGroup, entityID: g.ID, action: ActionUpdate,
		actor: user.ID, before: before, after: toGroup(after), mutationID: m.MutationID,
	})
	if err != nil {
		return 0, nil, err
	}
	n.add(g.ID, seq)
	return seq, conflict, nil
}

// deleteGroup soft-deletes (op delete) or restores (op restore) a group.
// Only owners may do either.
func (s *Service) deleteGroup(ctx context.Context, q *dbq.Queries, user dbq.User, m Mutation, n *notifications) (int64, *Conflict, error) {
	if err := decodePayload(m.Payload, &struct{}{}); err != nil {
		return 0, nil, err
	}
	g, me, err := activeMembership(ctx, q, m.EntityID, user.ID)
	if err != nil {
		return 0, nil, err
	}
	if me.Role != RoleOwner {
		return 0, nil, errForbidden("Only the group's owner can delete or restore it.")
	}
	restore := m.Op == "restore"
	if g.DeletedAt.Valid != restore {
		return 0, nil, nil // already in the requested state
	}
	now := s.nowMs()
	deletedAt := sql.NullInt64{Int64: now, Valid: !restore}
	if err := q.SetGroupDeleted(ctx, dbq.SetGroupDeletedParams{DeletedAt: deletedAt, UpdatedAt: now, ID: g.ID}); err != nil {
		return 0, nil, err
	}
	after, err := q.GetGroup(ctx, g.ID)
	if err != nil {
		return 0, nil, err
	}
	action := ActionDelete
	if restore {
		action = ActionRestore
	}
	seq, err := record(ctx, q, now, change{
		groupID: g.ID, entityType: EntityGroup, entityID: g.ID, action: action,
		actor: user.ID, before: toGroup(g), after: toGroup(after), mutationID: m.MutationID,
	})
	if err != nil {
		return 0, nil, err
	}
	n.add(g.ID, seq)
	return seq, nil, nil
}

func (s *Service) createMember(ctx context.Context, q *dbq.Queries, user dbq.User, m Mutation, n *notifications) (int64, error) {
	var p struct {
		GroupID     string `json:"group_id"`
		DisplayName string `json:"display_name"`
		UserID      string `json:"user_id"`
	}
	if err := decodePayload(m.Payload, &p); err != nil {
		return 0, err
	}
	g, _, err := activeMembership(ctx, q, p.GroupID, user.ID)
	if err != nil {
		return 0, err
	}
	if g.DeletedAt.Valid {
		return 0, &Error{409, "deleted", "This group was deleted.", ""}
	}
	if !validClientID(m.EntityID) {
		return 0, &Error{400, "invalid_id", "Ids must be UUIDv7s.", ""}
	}
	if exists, err := q.MemberExists(ctx, m.EntityID); err != nil || exists {
		if err != nil {
			return 0, err
		}
		return 0, &Error{409, "exists", "This member already exists.", ""}
	}
	var targetUser sql.NullString
	var name string
	p.UserID = strings.TrimSpace(p.UserID)
	if p.UserID != "" {
		// Known users from another shared live group can be added directly;
		// strangers always require an invite link (no user enumeration).
		if p.UserID == user.ID {
			return 0, &Error{409, "already_member", "You're already in this group.", "user_id"}
		}
		shared, err := q.ShareLiveGroup(ctx, dbq.ShareLiveGroupParams{UserID: optStr(user.ID), UserID_2: optStr(p.UserID)})
		if err != nil {
			return 0, err
		}
		if !shared {
			return 0, errForbidden("Choose someone from your other groups.")
		}
		if _, err := q.GetMembershipByUser(ctx, dbq.GetMembershipByUserParams{GroupID: g.ID, UserID: optStr(p.UserID)}); err == nil {
			return 0, &Error{409, "already_member", "This person is already in the group.", "user_id"}
		} else if !errors.Is(err, sql.ErrNoRows) {
			return 0, err
		}
		name, err = q.GetUserName(ctx, p.UserID)
		if err != nil {
			return 0, err
		}
		targetUser = optStr(p.UserID)
	} else {
		name, err = cleanName("display_name", p.DisplayName)
		if err != nil {
			return 0, err
		}
	}
	now := s.nowMs()
	if err := q.CreateMember(ctx, dbq.CreateMemberParams{
		ID: m.EntityID, GroupID: g.ID, UserID: targetUser, DisplayName: name, Role: RoleMember, JoinedAt: now, UpdatedAt: now,
	}); err != nil {
		return 0, err
	}
	mem, err := q.GetMember(ctx, m.EntityID)
	if err != nil {
		return 0, err
	}
	seq, err := record(ctx, q, now, change{
		groupID: g.ID, entityType: EntityMember, entityID: mem.ID, action: ActionCreate,
		actor: user.ID, after: toMember(mem, ""), mutationID: m.MutationID,
	})
	if err != nil {
		return 0, err
	}
	n.add(g.ID, seq)
	return seq, nil
}

// memberForWrite loads a member and checks the caller belongs to its live group.
func memberForWrite(ctx context.Context, q *dbq.Queries, user dbq.User, memberID string) (dbq.GroupMember, error) {
	mem, err := q.GetMember(ctx, memberID)
	if errors.Is(err, sql.ErrNoRows) {
		return mem, errNotFound()
	}
	if err != nil {
		return mem, err
	}
	g, _, err := activeMembership(ctx, q, mem.GroupID, user.ID)
	if err != nil {
		return mem, err
	}
	if g.DeletedAt.Valid {
		return mem, &Error{409, "deleted", "This group was deleted.", ""}
	}
	if mem.DeletedAt.Valid {
		return mem, &Error{409, "deleted", "This member was removed.", ""}
	}
	return mem, nil
}

func (s *Service) updateMember(ctx context.Context, q *dbq.Queries, user dbq.User, m Mutation, n *notifications) (int64, *Conflict, error) {
	var p struct {
		DisplayName opt[string] `json:"display_name"`
		Left        opt[bool]   `json:"left"`
		UserID      opt[string] `json:"user_id"`
	}
	if err := decodePayload(m.Payload, &p); err != nil {
		return 0, nil, err
	}
	mem, err := memberForWrite(ctx, q, user, m.EntityID)
	if err != nil {
		return 0, nil, err
	}
	if p.UserID.Set {
		if p.Left.Set {
			return 0, nil, fieldErr("user_id", "invalid", "Can't link and leave in the same change.")
		}
		targetID := strings.TrimSpace(p.UserID.Val)
		if targetID == "" {
			return 0, nil, fieldErr("user_id", "invalid", "Choose someone from your other groups.")
		}
		if mem.UserID.Valid {
			if mem.UserID.String == targetID {
				return 0, nil, nil // already linked to this account
			}
			return 0, nil, &Error{409, "already_claimed", "This member is already linked to an account.", "user_id"}
		}
		if targetID == user.ID {
			return 0, nil, &Error{409, "already_member", "You're already in this group.", "user_id"}
		}
		shared, err := q.ShareLiveGroup(ctx, dbq.ShareLiveGroupParams{UserID: optStr(user.ID), UserID_2: optStr(targetID)})
		if err != nil {
			return 0, nil, err
		}
		if !shared {
			return 0, nil, errForbidden("Choose someone from your other groups.")
		}
		if existing, err := q.GetMembershipByUser(ctx, dbq.GetMembershipByUserParams{GroupID: mem.GroupID, UserID: optStr(targetID)}); err == nil {
			if existing.LeftAt.Valid {
				return 0, nil, &Error{409, "already_member", "This person was already in this group. Send them an invite link to rejoin.", "user_id"}
			}
			return 0, nil, &Error{409, "already_member", "This person is already in the group.", "user_id"}
		} else if !errors.Is(err, sql.ErrNoRows) {
			return 0, nil, err
		}
		targetName, err := q.GetUserName(ctx, targetID)
		if err != nil {
			return 0, nil, err
		}
		conflict, err := s.conflictWith(ctx, q, user, m, mem.Version)
		if err != nil {
			return 0, nil, err
		}
		now := s.nowMs()
		rows, err := q.ClaimGhostMember(ctx, dbq.ClaimGhostMemberParams{
			UserID: optStr(targetID), DisplayName: targetName, UpdatedAt: now, ID: mem.ID, GroupID: mem.GroupID,
		})
		if err != nil {
			return 0, nil, err
		}
		if rows == 0 {
			return 0, nil, &Error{409, "already_claimed", "Someone already claimed this member.", "user_id"}
		}
		after, err := q.GetMember(ctx, mem.ID)
		if err != nil {
			return 0, nil, err
		}
		seq, err := record(ctx, q, now, change{
			groupID: mem.GroupID, entityType: EntityMember, entityID: mem.ID, action: ActionUpdate,
			actor: user.ID, before: toMember(mem, ""), after: toMember(after, ""), mutationID: m.MutationID,
		})
		if err != nil {
			return 0, nil, err
		}
		n.add(mem.GroupID, seq)
		return seq, conflict, nil
	}
	self := mem.UserID.Valid && mem.UserID.String == user.ID
	var name string
	if p.DisplayName.Set {
		if mem.UserID.Valid && !self {
			return 0, nil, errForbidden("You can rename yourself and placeholder members only.")
		}
		if name, err = cleanName("display_name", p.DisplayName.Val); err != nil {
			return 0, nil, err
		}
	}
	if p.Left.Set {
		if !p.Left.Val {
			return 0, nil, &Error{422, "invalid", "Use an invite link to rejoin a group.", "left"}
		}
		if !self {
			return 0, nil, errForbidden("Members leave a group themselves.")
		}
	}
	conflict, err := s.conflictWith(ctx, q, user, m, mem.Version)
	if err != nil {
		return 0, nil, err
	}
	now := s.nowMs()
	if p.DisplayName.Set && name != mem.DisplayName {
		if err := q.UpdateMemberName(ctx, dbq.UpdateMemberNameParams{DisplayName: name, UpdatedAt: now, ID: mem.ID}); err != nil {
			return 0, nil, err
		}
	}
	leaving := p.Left.Set && !mem.LeftAt.Valid
	if leaving {
		// Soft-leave: the row stays so historical splits keep their member.
		if err := q.SetMemberLeft(ctx, dbq.SetMemberLeftParams{
			LeftAt: sql.NullInt64{Int64: now, Valid: true}, Role: RoleMember, UpdatedAt: now, ID: mem.ID,
		}); err != nil {
			return 0, nil, err
		}
	}
	after, err := q.GetMember(ctx, mem.ID)
	if err != nil {
		return 0, nil, err
	}
	if after.Version == mem.Version {
		return 0, conflict, nil // nothing changed
	}
	seq, err := record(ctx, q, now, change{
		groupID: mem.GroupID, entityType: EntityMember, entityID: mem.ID, action: ActionUpdate,
		actor: user.ID, before: toMember(mem, ""), after: toMember(after, ""), mutationID: m.MutationID,
	})
	if err != nil {
		return 0, nil, err
	}
	if leaving {
		// The person who left hears about it too, so their other devices
		// drop the group.
		n.add(mem.GroupID, seq, user.ID)
		if mem.Role == RoleOwner {
			if seq, err = s.handOverOwnership(ctx, q, mem, now); err != nil {
				return 0, nil, err
			}
			n.add(mem.GroupID, seq)
		}
	} else {
		n.add(mem.GroupID, seq)
	}
	return seq, conflict, nil
}

// handOverOwnership promotes the longest-standing remaining account when the
// last owner leaves. A group with only placeholders left keeps no owner.
func (s *Service) handOverOwnership(ctx context.Context, q *dbq.Queries, leaver dbq.GroupMember, now int64) (int64, error) {
	owners, err := q.CountOwners(ctx, leaver.GroupID)
	if err != nil || owners > 0 {
		return 0, err
	}
	next, err := q.OldestActiveRegisteredMember(ctx, dbq.OldestActiveRegisteredMemberParams{GroupID: leaver.GroupID, ID: leaver.ID})
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	if err := q.SetMemberRole(ctx, dbq.SetMemberRoleParams{Role: RoleOwner, UpdatedAt: now, ID: next.ID}); err != nil {
		return 0, err
	}
	after, err := q.GetMember(ctx, next.ID)
	if err != nil {
		return 0, err
	}
	return record(ctx, q, now, change{
		groupID: next.GroupID, entityType: EntityMember, entityID: next.ID, action: ActionUpdate,
		before: toMember(next, ""), after: toMember(after, ""),
	})
}

func (s *Service) deleteMember(ctx context.Context, q *dbq.Queries, user dbq.User, m Mutation, n *notifications) (int64, *Conflict, error) {
	if err := decodePayload(m.Payload, &struct{}{}); err != nil {
		return 0, nil, err
	}
	mem, err := memberForWrite(ctx, q, user, m.EntityID)
	var ge *Error
	if errors.As(err, &ge) && ge.Code == "deleted" && mem.DeletedAt.Valid {
		return 0, nil, nil // already removed
	}
	if err != nil {
		return 0, nil, err
	}
	if mem.UserID.Valid {
		return 0, nil, errForbidden("Only placeholder members can be removed; people leave a group themselves.")
	}
	// History keeps its members: a placeholder who appears in an expense
	// (deleted ones too, which can be restored) or a payment stays.
	used, err := q.MemberHasHistory(ctx, mem.ID)
	if err != nil {
		return 0, nil, err
	}
	if used.Valid && used.Bool {
		return 0, nil, &Error{409, "in_use", mem.DisplayName + " appears in expenses or payments, so they can't be removed.", ""}
	}
	now := s.nowMs()
	if err := q.SetMemberDeleted(ctx, dbq.SetMemberDeletedParams{DeletedAt: sql.NullInt64{Int64: now, Valid: true}, UpdatedAt: now, ID: mem.ID}); err != nil {
		return 0, nil, err
	}
	after, err := q.GetMember(ctx, mem.ID)
	if err != nil {
		return 0, nil, err
	}
	seq, err := record(ctx, q, now, change{
		groupID: mem.GroupID, entityType: EntityMember, entityID: mem.ID, action: ActionDelete,
		actor: user.ID, before: toMember(mem, ""), after: toMember(after, ""), mutationID: m.MutationID,
	})
	if err != nil {
		return 0, nil, err
	}
	n.add(mem.GroupID, seq)
	return seq, nil, nil
}

// visibleEntity returns the entity as userID may see it, or JSON null.
func (s *Service) visibleEntity(ctx context.Context, q *dbq.Queries, userID, entityType, entityID string) (json.RawMessage, error) {
	null := json.RawMessage("null")
	visible := func(groupID string) (bool, error) {
		if _, _, err := activeMembership(ctx, q, groupID, userID); err != nil {
			return false, ignoreDomain(err)
		}
		return true, nil
	}
	var v any
	var groupID string
	var err error
	switch entityType {
	case EntityGroup:
		g, _, err := activeMembership(ctx, q, entityID, userID)
		if err != nil {
			return null, ignoreDomain(err)
		}
		v = toGroup(g)
	case EntityPrefs:
		if _, _, err := activeMembership(ctx, q, entityID, userID); err != nil {
			return null, ignoreDomain(err)
		}
		p, err := loadPrefs(ctx, q, userID, entityID)
		if err != nil {
			return null, err
		}
		v = p
	case EntityMember:
		var mem dbq.GroupMember
		if mem, err = q.GetMember(ctx, entityID); err == nil {
			groupID = mem.GroupID
			m := toMember(mem, userID)
			err = paymentCache{}.fill(ctx, q, &m)
			v = m
		}
	case EntityExpense:
		var e Expense
		if e, err = loadExpense(ctx, q, entityID); err == nil {
			groupID, v = e.GroupID, e
		}
	case EntitySettlement:
		var st dbq.Settlement
		if st, err = q.GetSettlement(ctx, entityID); err == nil {
			groupID, v = st.GroupID, toSettlement(st)
		}
	case EntityCategory:
		var c dbq.Category
		if c, err = q.GetCategory(ctx, entityID); err == nil {
			if !c.GroupID.Valid {
				return null, nil
			}
			groupID, v = c.GroupID.String, toCategory(c)
		}
	case EntityRecurring:
		var r dbq.RecurringRule
		if r, err = q.GetRecurringRule(ctx, entityID); err == nil {
			groupID, v = r.GroupID, toRecurring(r)
		}
	case EntityAttachment:
		var a dbq.Attachment
		if a, err = q.GetAttachment(ctx, entityID); err == nil {
			groupID, v = a.GroupID, toAttachment(a)
		}
	default:
		return null, nil
	}
	if errors.Is(err, sql.ErrNoRows) {
		return null, nil
	}
	if err != nil {
		return null, err
	}
	if groupID != "" {
		ok, err := visible(groupID)
		if err != nil || !ok {
			return null, err
		}
	}
	b, err := json.Marshal(v)
	return b, err
}

// ignoreDomain swallows client-facing errors (not found etc.), keeping
// internal ones.
func ignoreDomain(err error) error {
	var ge *Error
	if errors.As(err, &ge) {
		return nil
	}
	return err
}
