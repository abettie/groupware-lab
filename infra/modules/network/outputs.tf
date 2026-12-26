output "vpc_id" {
  value = aws_vpc.this.id
}

output "public_subnet_ids" {
  value = [for az_id in var.az_ids : aws_subnet.public[az_id].id]
}

output "private_subnet_ids" {
  value = [for az_id in var.az_ids : aws_subnet.private[az_id].id]
}

output "security_group_ids" {
  value = { for key, group in aws_security_group.this : key => group.id }
}
