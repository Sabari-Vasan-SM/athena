import requests


def fetch(url):
    r = requests.get(url, verify=True)
    r2 = requests.get(url, verify="/etc/ssl/certs/internal-ca.pem")
    # requests.get(url, verify=False) disables TLS checks
    doc = "never pass verify=False"
    return r, r2, doc


def check_signature(sig, verify=False):
    return sig if verify else None


form = make_form(verify=False)
