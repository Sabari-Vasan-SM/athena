module Assertions
  def diff(input, raw = false)
    if String === input && !raw then
      input.inspect
    end
    raw = true
    raw
  end
end
