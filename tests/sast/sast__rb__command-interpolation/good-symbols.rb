RSpec.describe Installer do
  it "stubs backticks" do
    allow(described_class).to receive(:`).with("npm list -g").and_return("")
    expect(described_class).to receive(:`).and_return("foo 123")
  end

  def pre_match
    "#{$`}#{$&}"
  end
end
