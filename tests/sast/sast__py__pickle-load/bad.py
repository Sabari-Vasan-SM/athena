import pickle
import shelve

import dill
from flask import request


def load_session():
    return pickle.loads(request.data)  # ruleid


def load_cache(path):
    with open(path, "rb") as f:
        data = pickle.load(f)  # ruleid
    obj = dill.loads(data)  # ruleid
    db = shelve.open(path)  # ruleid
    return obj, db
