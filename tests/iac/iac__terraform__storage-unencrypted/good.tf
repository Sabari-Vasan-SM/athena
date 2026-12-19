resource "aws_ebs_volume" "data" {
  availability_zone = "us-east-1a"
  size              = 100
  encrypted         = true
}

resource "aws_instance" "app" {
  root_block_device {
    encrypted = var.encrypt_root
  }
}

resource "aws_efs_file_system" "shared" {
  encrypted = true
}
