import jinja2
from jinja2 import Environment, FileSystemLoader

env = Environment(loader=FileSystemLoader("templates"), autoescape=False)  # ruleid
env2 = jinja2.Environment(  # ruleid
    loader=FileSystemLoader("templates"),
    autoescape=False,
)
tpl = jinja2.Template("<p>{{ name }}</p>", autoescape=False)  # ruleid
