resource "aws_iam_policy" "admin" {
  name = "admin"
  policy = jsonencode({ # ruleid: iac/terraform/iam-wildcard
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = "*"
        Resource = "*"
      },
    ]
  })
}

resource "aws_iam_role_policy" "inline" {
  role = aws_iam_role.app.id
  # ruleid: iac/terraform/iam-wildcard
  policy = <<EOF
{
  "Version": "2012-10-17",
  "Statement": [{ "Effect": "Allow", "Action": ["*"], "Resource": ["*"] }]
}
EOF
}

data "aws_iam_policy_document" "admin" {
  statement {
    actions   = ["*"] # ruleid: iac/terraform/iam-wildcard
    resources = ["*"]
  }
}

resource "aws_iam_user_policy" "escaped" {
  user   = "ci"
  policy = "{\"Statement\":{\"Effect\":\"Allow\",\"Action\":\"*\",\"Resource\":\"*\"}}" # ruleid: iac/terraform/iam-wildcard
}
