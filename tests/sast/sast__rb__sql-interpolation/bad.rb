class UsersController < ApplicationController
  def index
    @users = User.where("name = '#{params[:name]}'") # ruleid
    @users = User.order("#{params[:sort]} #{params[:dir]}") # ruleid
    @rows = User.find_by_sql("SELECT * FROM users WHERE email = '" + params[:email] + "'") # ruleid
    ActiveRecord::Base.connection.execute("DELETE FROM logs WHERE user_id = #{current_user.uuid}") # ruleid
    @names = User.where "role = '#{role}'" # ruleid
  end
end
