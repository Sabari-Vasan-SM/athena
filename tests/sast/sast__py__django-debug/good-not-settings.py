# A test helper, not a settings module.
DEBUG = True


def log(msg):
    if DEBUG:
        print(msg)
