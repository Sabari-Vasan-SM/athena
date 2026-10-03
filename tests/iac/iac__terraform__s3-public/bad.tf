resource "aws_s3_bucket" "site" {
  bucket = "my-site"
  acl    = "public-read" # ruleid: iac/terraform/s3-public
}

resource "aws_s3_bucket_acl" "uploads" {
  bucket = aws_s3_bucket.uploads.id
  acl    = "public-read-write" # ruleid: iac/terraform/s3-public
}

resource "aws_s3_bucket_public_access_block" "site" {
  bucket                  = aws_s3_bucket.site.id
  block_public_acls       = false # ruleid: iac/terraform/s3-public
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = false # ruleid: iac/terraform/s3-public
}
