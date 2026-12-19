import httpx
import requests


def fetch(url):
    r = requests.get(url, verify=False)  # ruleid
    requests.post(  # comment
        url,
        json={},
        verify=False,  # ruleid
    )
    with httpx.Client(verify=False) as client:  # ruleid
        client.get(url)
    s = requests.Session()
    s.verify = False  # ruleid
    return r
