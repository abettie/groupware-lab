output "cluster_name" {
  value = element(split("/", var.cluster_arn), 1)
}

output "service_name" {
  value = aws_ecs_service.this.name
}
