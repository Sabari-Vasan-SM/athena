class SessionsController < ApplicationController
  def restore
    config = YAML.safe_load(params[:config])
    settings = YAML.load(File.read("config.yml"), permitted_classes: [Symbol])
    doc = YAML.safe_load_file("data.yml", permitted_classes: [Date])
    blob = Marshal.dump(config)
    json = JSON.parse(cookies[:state])
    # Marshal.load(cookies[:state]) is remote code execution
    note = "YAML.load(params[:x])"
  end
end
