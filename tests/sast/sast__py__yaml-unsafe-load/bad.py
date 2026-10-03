import yaml


def parse(text, path):
    a = yaml.load(text, Loader=yaml.Loader)  # ruleid
    b = yaml.unsafe_load(text)  # ruleid
    c = yaml.load(text)  # ruleid
    with open(path) as f:
        d = yaml.load(f, Loader=yaml.UnsafeLoader)  # ruleid
    e = list(yaml.load_all(text, Loader=yaml.CLoader))  # ruleid
    return a, b, c, d, e
