package tools

import (
	"context"
	"os/exec"
)

func Archive(ctx context.Context, dir, name string) error {
	if err := exec.Command("tar", "czf", "/tmp/"+name+".tgz", dir).Run(); err != nil {
		return err
	}
	if err := exec.Command("sh", "-c", "ls -l /var/log").Run(); err != nil {
		return err
	}
	// exec.Command("sh", "-c", userInput) would be dangerous
	return exec.CommandContext(ctx, "git", "log", name).Run()
}
