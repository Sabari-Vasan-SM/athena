import jinja2
from jinja2 import Environment, FileSystemLoader, select_autoescape

env = Environment(loader=FileSystemLoader("templates"), autoescape=True)
env2 = jinja2.Environment(loader=FileSystemLoader("t"), autoescape=select_autoescape(["html"]))
text_env = Environment(loader=FileSystemLoader("emails"))
# Environment(autoescape=False) would be unsafe
doc = "Environment(autoescape=False)"
