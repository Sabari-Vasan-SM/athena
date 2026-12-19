module CommentsHelper
  ICON = "<svg></svg>".freeze

  def render_comment(comment)
    sanitize(comment.body)
  end

  def icon
    ICON.html_safe
  end

  def label
    "<b>Static</b>".html_safe
  end

  def footer
    raw(t("footer.html"))
  end

  def title(user)
    content_tag(:b, user.name).html_safe
  end

  def check(s)
    s.html_safe?
  end
  # params[:q].html_safe would be XSS
  NOTE = "raw(params[:x])"
end
