class ReportsController < ApplicationController
  ALLOWED = %w[summary detail].freeze

  def show
    eval("1 + 2")
    @report.send(:summary)
    @report.public_send(ALLOWED.include?(params[:m]) ? params[:m].to_sym : :summary)
    klass = "Report".constantize
    %w[name email].each do |attr|
      class_eval "def #{attr}_present?; #{attr}.present?; end"
    end
    instance_eval do
      @ready = true
    end
    # eval(params[:code]) would be remote code execution
    note = "eval(params[:x])"
  end
end
