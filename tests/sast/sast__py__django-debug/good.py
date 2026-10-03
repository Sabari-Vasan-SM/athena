import os

DEBUG = os.environ.get("DJANGO_DEBUG") == "1"
# DEBUG = True
TEMPLATE_DEBUG = True

INSTALLED_APPS = [
    "django.contrib.admin",
]

ROOT_URLCONF = "mysite.urls"
