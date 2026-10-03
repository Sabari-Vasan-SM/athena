require "shellwords"

class BackupJob
  def perform(path, host)
    system("tar", "czf", "/tmp/backup.tgz", path)
    system("uptime")
    output = `uptime`
    out = %x(df -h)
    system("ping -c 1 #{Shellwords.escape(host)}")
    system("ls #{path.shellescape}")
    Open3.capture2("git", "log", path)
    # system("rm -rf #{path}") would be dangerous
    note = "`ls #{path}`"
  end
end
