import sys
from flask import request


def calc():
    expr = request.args.get("expr")
    return eval(expr)  # ruleid


def run_plugin(name):
    code = open(f"plugins/{name}.py").read()
    exec(code)  # ruleid
    exec(f"result = {name}()")  # ruleid


value = eval(sys.argv[1])  # ruleid
