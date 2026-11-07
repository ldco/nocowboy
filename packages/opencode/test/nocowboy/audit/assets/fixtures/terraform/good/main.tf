resource "aws_security_group" "closed" {
  ingress {
    cidr_blocks = ["10.0.0.0/8"]
  }
}
resource "example_db" "main" {
  password = var.db_password
}
resource "example_container" "main" {
  privileged = false
}
