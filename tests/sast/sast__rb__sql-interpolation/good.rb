class UsersController < ApplicationController
  def index
    @users = User.where("name = ?", params[:name])
    @users = User.where(name: params[:name])
    @users = User.where("id = #{params[:id].to_i}")
    @users = User.order(created_at: :desc)
    @users = User.where("created_at > ?", 1.day.ago).order("name ASC")
    @rows = User.find_by_sql(["SELECT * FROM users WHERE email = ?", params[:email]])
    # User.where("name = '#{params[:name]}'") is SQL injection
    note = "User.where(\"name = '#{x}'\")"
    @active = @users.select { |u| u.active? }
  end
end
