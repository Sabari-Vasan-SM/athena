import json
import pickle


def save(obj, path):
    with open(path, "wb") as f:
        pickle.dump(obj, f)
    s = pickle.dumps(obj)
    # pickle.loads(data) on untrusted input is dangerous
    doc = "never call pickle.load(f) on uploads"
    return json.loads(s.decode("latin-1")), doc
