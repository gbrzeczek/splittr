package groups

import (
	"context"
	"database/sql"
	"errors"

	"github.com/gbrzeczek/splittr/backend/internal/db/dbq"
)

// Category colors are the 8 keys of DESIGN.md §2.4; custom categories pick
// from the same set.
var categoryColors = map[string]bool{
	"food": true, "groceries": true, "transport": true, "lodging": true,
	"activities": true, "utilities": true, "shopping": true, "other": true,
}

// categoryIcons is the Lucide icon allowlist for categories (mirrored in
// frontend/src/features/expenses/categories.ts).
var categoryIcons = map[string]bool{
	"utensils": true, "shopping-basket": true, "tram-front": true, "bed-double": true,
	"ticket": true, "plug-zap": true, "shopping-bag": true, "circle-ellipsis": true,
	"coffee": true, "beer": true, "fuel": true, "plane": true, "gift": true,
	"heart-pulse": true, "house": true, "baby": true, "dog": true, "music": true,
	"wifi": true, "car": true,
}

// Category is a custom group category (built-ins are fixed and not synced).
type Category struct {
	ID        string `json:"id"`
	GroupID   string `json:"group_id"`
	Name      string `json:"name"`
	Icon      string `json:"icon"`
	Color     string `json:"color"`
	Version   int64  `json:"version"`
	UpdatedAt int64  `json:"updated_at"`
	DeletedAt *int64 `json:"deleted_at"`
}

func toCategory(c dbq.Category) Category {
	return Category{ID: c.ID, GroupID: c.GroupID.String, Name: c.Name, Icon: c.Icon, Color: c.Color,
		Version: c.Version, UpdatedAt: c.UpdatedAt, DeletedAt: nullInt(c.DeletedAt)}
}

func validateCategory(name, icon, color string) (string, error) {
	name, err := cleanName("name", name)
	if err != nil {
		return "", err
	}
	if !categoryIcons[icon] {
		return "", fieldErr("icon", "invalid", "Choose an icon.")
	}
	if !categoryColors[color] {
		return "", fieldErr("color", "invalid", "Choose a color.")
	}
	return name, nil
}

func (s *Service) createCategory(ctx context.Context, q *dbq.Queries, user dbq.User, m Mutation, n *notifications) (int64, error) {
	var p struct {
		GroupID string `json:"group_id"`
		Name    string `json:"name"`
		Icon    string `json:"icon"`
		Color   string `json:"color"`
	}
	if err := decodePayload(m.Payload, &p); err != nil {
		return 0, err
	}
	g, _, err := liveGroup(ctx, q, p.GroupID, user.ID)
	if err != nil {
		return 0, err
	}
	if !validClientID(m.EntityID) {
		return 0, &Error{400, "invalid_id", "Ids must be UUIDv7s.", ""}
	}
	if _, err := q.GetCategory(ctx, m.EntityID); err == nil {
		return 0, &Error{409, "exists", "This category already exists.", ""}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	name, err := validateCategory(p.Name, p.Icon, p.Color)
	if err != nil {
		return 0, err
	}
	now := s.nowMs()
	if err := q.CreateCategory(ctx, dbq.CreateCategoryParams{
		ID: m.EntityID, GroupID: optStr(g.ID), Name: name, Icon: p.Icon, Color: p.Color, CreatedBy: optStr(user.ID), UpdatedAt: now,
	}); err != nil {
		return 0, err
	}
	c, err := q.GetCategory(ctx, m.EntityID)
	if err != nil {
		return 0, err
	}
	seq, err := record(ctx, q, now, change{
		groupID: g.ID, entityType: EntityCategory, entityID: c.ID, action: ActionCreate,
		actor: user.ID, after: toCategory(c), mutationID: m.MutationID,
	})
	if err != nil {
		return 0, err
	}
	n.add(g.ID, seq)
	return seq, nil
}

// categoryForWrite loads a custom category of a live group the caller belongs
// to. Built-in categories can't be changed.
func categoryForWrite(ctx context.Context, q *dbq.Queries, user dbq.User, id string) (dbq.Category, dbq.Group, error) {
	c, err := q.GetCategory(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return c, dbq.Group{}, errNotFound()
	}
	if err != nil {
		return c, dbq.Group{}, err
	}
	if !c.GroupID.Valid {
		return c, dbq.Group{}, errForbidden("Built-in categories can't be changed.")
	}
	g, _, err := liveGroup(ctx, q, c.GroupID.String, user.ID)
	return c, g, err
}

func (s *Service) updateCategory(ctx context.Context, q *dbq.Queries, user dbq.User, m Mutation, n *notifications) (int64, *Conflict, error) {
	var p struct {
		Name  opt[string] `json:"name"`
		Icon  opt[string] `json:"icon"`
		Color opt[string] `json:"color"`
	}
	if err := decodePayload(m.Payload, &p); err != nil {
		return 0, nil, err
	}
	c, g, err := categoryForWrite(ctx, q, user, m.EntityID)
	if err != nil {
		return 0, nil, err
	}
	if c.DeletedAt.Valid {
		return 0, nil, &Error{409, "deleted", "This category was deleted.", ""}
	}
	name, icon, color := c.Name, c.Icon, c.Color
	setIf(&name, p.Name)
	setIf(&icon, p.Icon)
	setIf(&color, p.Color)
	if name, err = validateCategory(name, icon, color); err != nil {
		return 0, nil, err
	}
	conflict, err := s.conflictWith(ctx, q, user, m, c.Version)
	if err != nil {
		return 0, nil, err
	}
	now := s.nowMs()
	if err := q.UpdateCategory(ctx, dbq.UpdateCategoryParams{Name: name, Icon: icon, Color: color, UpdatedAt: now, ID: c.ID}); err != nil {
		return 0, nil, err
	}
	after, err := q.GetCategory(ctx, c.ID)
	if err != nil {
		return 0, nil, err
	}
	seq, err := record(ctx, q, now, change{
		groupID: g.ID, entityType: EntityCategory, entityID: c.ID, action: ActionUpdate,
		actor: user.ID, before: toCategory(c), after: toCategory(after), mutationID: m.MutationID,
	})
	if err != nil {
		return 0, nil, err
	}
	n.add(g.ID, seq)
	return seq, conflict, nil
}

// deleteCategory soft-deletes or restores a custom category. Expenses keep
// pointing at a deleted category, which still renders by name.
func (s *Service) deleteCategory(ctx context.Context, q *dbq.Queries, user dbq.User, m Mutation, n *notifications) (int64, *Conflict, error) {
	if err := decodePayload(m.Payload, &struct{}{}); err != nil {
		return 0, nil, err
	}
	c, g, err := categoryForWrite(ctx, q, user, m.EntityID)
	if err != nil {
		return 0, nil, err
	}
	restore := m.Op == "restore"
	if c.DeletedAt.Valid != restore {
		return 0, nil, nil
	}
	now := s.nowMs()
	if err := q.SetCategoryDeleted(ctx, dbq.SetCategoryDeletedParams{DeletedAt: sql.NullInt64{Int64: now, Valid: !restore}, UpdatedAt: now, ID: c.ID}); err != nil {
		return 0, nil, err
	}
	after, err := q.GetCategory(ctx, c.ID)
	if err != nil {
		return 0, nil, err
	}
	action := ActionDelete
	if restore {
		action = ActionRestore
	}
	seq, err := record(ctx, q, now, change{
		groupID: g.ID, entityType: EntityCategory, entityID: c.ID, action: action,
		actor: user.ID, before: toCategory(c), after: toCategory(after), mutationID: m.MutationID,
	})
	if err != nil {
		return 0, nil, err
	}
	n.add(g.ID, seq)
	return seq, nil, nil
}
