provider "aws" {
  region  = "us-east-1"
  profile = "default"
}

provider "aws" {
  alias      = "ci"
  access_key = var.access_key
  secret_key = "${var.secret_key}"
}

provider "postgresql" {
  host     = "db.example.com"
  password = ""
}
