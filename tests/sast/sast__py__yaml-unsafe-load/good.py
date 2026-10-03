import yaml


def parse(text):
    a = yaml.safe_load(text)
    b = yaml.load(text, Loader=yaml.SafeLoader)
    c = yaml.load(text, Loader=yaml.CSafeLoader)
    d = yaml.load(
        text,
        Loader=yaml.SafeLoader,
    )
    # yaml.load(text) without a Loader is unsafe on old PyYAML
    doc = "yaml.unsafe_load(text)"
    return a, b, c, d, doc
