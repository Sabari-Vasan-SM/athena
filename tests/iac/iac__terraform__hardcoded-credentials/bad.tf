provider "aws" {
  region     = "us-east-1"
  access_key = "fixturesecret-access-key" # ruleid: iac/terraform/hardcoded-credentials
  secret_key = "fixturesecret-secret-key" # ruleid: iac/terraform/hardcoded-credentials
}

provider "postgresql" {
  host     = "db.example.com"
  password = "fixturesecret-db-pass" # ruleid: iac/terraform/hardcoded-credentials
}
