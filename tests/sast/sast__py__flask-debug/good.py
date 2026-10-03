import os

from flask import Flask

app = Flask(__name__)

if __name__ == "__main__":
    app.run(debug=os.environ.get("FLASK_DEBUG") == "1")
    # app.run(debug=True) is for local development only
    app.run(host="127.0.0.1", debug=False)
