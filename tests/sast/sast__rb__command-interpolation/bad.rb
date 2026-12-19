class BackupJob
  def perform(path, host)
    system("tar czf /tmp/backup.tgz #{path}") # ruleid
    output = `ping -c 1 #{host}` # ruleid
    exec "rsync -a #{path} backup:/srv" # ruleid
    out = %x(du -sh #{path}) # ruleid
    IO.popen("whois " + host) { |io| io.read } # ruleid
    stdout, status = Open3.capture2("nslookup #{params[:domain]}") # ruleid
  end
end
