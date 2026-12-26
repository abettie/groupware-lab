locals {
  environment = "prod"
  vpc_cidr    = "10.20.0.0/16"
  az_ids      = ["apne1-az1", "apne1-az4"]

  # false は、terraform destroy で DB とファイルを消し切れる
  protect_data             = true
  db_instance_class        = "db.t4g.small"
  db_max_allocated_storage = 100
  db_multi_az              = false
  backup_retention_days    = 35
  log_retention_days       = 365
}
