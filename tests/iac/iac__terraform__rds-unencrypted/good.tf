resource "aws_db_instance" "main" {
  engine            = "postgres"
  storage_encrypted = true
  kms_key_id        = aws_kms_key.db.arn
}

resource "aws_rds_cluster" "aurora" {
  engine            = "aurora-postgresql"
  storage_encrypted = var.encrypt
}

resource "aws_db_instance" "replica" {
  replicate_source_db = aws_db_instance.main.identifier
}
