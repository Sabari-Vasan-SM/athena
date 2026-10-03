package store

import (
	"context"
	"database/sql"
	"fmt"
)

func FindUser(ctx context.Context, db *sql.DB, name, order string) error {
	rows, err := db.Query(fmt.Sprintf("SELECT * FROM users WHERE name = '%s'", name)) // ruleid
	if err != nil {
		return err
	}
	defer rows.Close()
	_, err = db.ExecContext(ctx, "DELETE FROM users WHERE name = '"+name+"'") // ruleid
	q := fmt.Sprintf("SELECT id FROM users ORDER BY %s", order) // ruleid
	row := db.QueryRowContext(ctx, q)
	_ = row
	return err
}
