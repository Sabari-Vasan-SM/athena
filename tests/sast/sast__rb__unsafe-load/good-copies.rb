class Config
  def defaults
    @options = Marshal.load Marshal.dump @defaults # deep copy
    copy = Marshal.load(Marshal.dump(DEFAULTS))
    config = YAML.load_file(File.join(__dir__, "config.yml"))
    settings = YAML.load(File.read(path))
    [copy, config, settings]
  end
end
