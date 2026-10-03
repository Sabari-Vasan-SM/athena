import hashlib


def hash_password(password):
    return hashlib.md5(password.encode()).hexdigest()  # ruleid


def sign(data):
    h = hashlib.sha1(data)  # ruleid
    h2 = hashlib.new("md5", data)  # ruleid
    h3 = hashlib.new('sha1')  # ruleid
    return h, h2, h3
