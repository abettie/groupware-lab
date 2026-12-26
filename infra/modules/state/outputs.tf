output "backend_config" {
  description = "backend.hcl に書く内容"
  value       = <<-EOT
    bucket = "${aws_s3_bucket.this.bucket}"
    allowed_account_ids = ["${var.account_id}"]
  EOT
}

output "environment_marker" {
  # 値は dev か prod で、秘密ではない
  value = nonsensitive(aws_ssm_parameter.environment.value)
}
