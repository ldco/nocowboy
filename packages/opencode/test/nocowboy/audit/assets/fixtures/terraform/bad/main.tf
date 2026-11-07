resource "aws_security_group" "open" {
  ingress {
    cidr_blocks = ["0.0.0.0/0"]
  }
}
resource "example_db" "main" {
  password = "supersecret123"
}
resource "example_container" "main" {
  privileged = true
}
