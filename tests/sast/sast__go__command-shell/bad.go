package tools

import (
	"fmt"
	"os/exec"
)

func Archive(dir, name string) error {
	cmd := exec.Command("sh", "-c", "tar czf /tmp/"+name+".tgz "+dir) // ruleid
	if err := cmd.Run(); err != nil {
		return err
	}
	return exec.Command("/bin/bash", "-c", fmt.Sprintf("du -sh %s", dir)).Run() // ruleid
}

func Win(arg string) error {
	return exec.Command("cmd", "/c", arg).Run() // ruleid
}
