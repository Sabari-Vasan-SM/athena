resource "aws_ebs_volume" "data" {
  availability_zone = "us-east-1a"
  size              = 100
  encrypted         = false # ruleid: iac/terraform/storage-unencrypted
}

resource "aws_instance" "app" {
  ami           = "ami-0123456789abcdef0"
  instance_type = "t3.micro"
  root_block_device {
    encrypted = false # ruleid: iac/terraform/storage-unencrypted
  }
}

resource "aws_launch_template" "app" {
  block_device_mappings {
    device_name = "/dev/xvda"
    ebs {
      encrypted = "false" # ruleid: iac/terraform/storage-unencrypted
    }
  }
}

resource "aws_efs_file_system" "shared" {
  encrypted = false # ruleid: iac/terraform/storage-unencrypted
}
