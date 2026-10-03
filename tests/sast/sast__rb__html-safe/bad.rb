module CommentsHelper
  def render_comment(comment)
    comment.body.html_safe # ruleid
  end

  def greeting(user)
    "<b>Hello #{user.name}</b>".html_safe # ruleid
  end

  def search_term
    params[:q].html_safe # ruleid
  end

  def bio(user)
    raw(user.bio) # ruleid
  end
end
