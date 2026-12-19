package store

import (
	"context"
	"database/sql"
	"fmt"
)

const usersTable = "users"

func FindUser(ctx context.Context, db *sql.DB, name string) error {
	rows, err := db.Query("SELECT * FROM users WHERE name = $1", name)
	if err != nil {
		return err
	}
	defer rows.Close()
	_, err = db.ExecContext(ctx, "DELETE FROM users WHERE name = ?", name)
	// db.Query(fmt.Sprintf("SELECT * FROM users WHERE name = '%s'", name)) is unsafe
	msg := fmt.Sprintf("user %s not found", name)
	q := "SELECT id FROM " + "users"
	_ = db.QueryRowContext(ctx, q)
	_ = db.QueryRow(fmt.Sprintf("SELECT 1"))
	fmt.Println(msg)
	return err
}
