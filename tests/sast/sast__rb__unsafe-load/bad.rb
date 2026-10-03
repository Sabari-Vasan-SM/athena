class SessionsController < ApplicationController
  def restore
    data = Marshal.load(Base64.decode64(cookies[:state])) # ruleid
    config = YAML.load(params[:config]) # ruleid
    doc = YAML.unsafe_load(File.read("data.yml")) # ruleid
    cache = Marshal.load(File.binread("cache.bin")) # ruleid
    Psych.unsafe_load(request.body.read) # ruleid
  end
end
