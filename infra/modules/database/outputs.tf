output "address" {
  value = aws_db_instance.this.address
}

output "port" {
  value = aws_db_instance.this.port
}

output "master_user_secret_arn" {
  value = aws_db_instance.this.master_user_secret[0].secret_arn
}

output "engine_version" {
  value = aws_db_instance.this.engine_version_actual
}

# 以下は、環境ごとの値をテストで確かめるために出す
output "protection" {
  value = {
    deletion_protection      = aws_db_instance.this.deletion_protection
    skip_final_snapshot      = aws_db_instance.this.skip_final_snapshot
    delete_automated_backups = aws_db_instance.this.delete_automated_backups
    guarded                  = length(terraform_data.protection) == 1
    backup_retention_period  = aws_db_instance.this.backup_retention_period
  }
}

output "spec" {
  value = {
    instance_class        = aws_db_instance.this.instance_class
    allocated_storage     = aws_db_instance.this.allocated_storage
    max_allocated_storage = aws_db_instance.this.max_allocated_storage
    multi_az              = aws_db_instance.this.multi_az
    engine_version        = aws_db_instance.this.engine_version
    apply_immediately     = aws_db_instance.this.apply_immediately
    log_retention_days    = one(aws_cloudwatch_log_group.this[*].retention_in_days)
  }
}
