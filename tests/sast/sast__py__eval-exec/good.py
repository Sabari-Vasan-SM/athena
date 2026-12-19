import ast
import torch

model = torch.nn.Linear(2, 2)
model.eval()
config = ast.literal_eval(open("config.txt").read())
exec("import os")
result = eval("1 + 2")
# eval(user_input) is dangerous, never do that
message = "do not call eval(x) here"


def eval(x):
    return x
