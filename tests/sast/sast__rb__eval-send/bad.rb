class ReportsController < ApplicationController
  def show
    eval(params[:expr]) # ruleid
    @report.send(params[:method]) # ruleid
    klass = params[:type].constantize # ruleid
    @user.public_send(params[:field], params[:value]) # ruleid
    instance_eval "@#{params[:attr]}" # ruleid
  end

  def compute(formula)
    eval formula # ruleid
  end
end
