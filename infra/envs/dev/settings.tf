locals {
  environment = "dev"
  vpc_cidr    = "10.10.0.0/16"
  az_ids      = ["apne1-az1", "apne1-az4"]

  # false は、terraform destroy で DB とファイルを消し切れる
  protect_data             = false
  db_instance_class        = "db.t4g.micro"
  db_max_allocated_storage = null
  db_multi_az              = false
  backup_retention_days    = 1
  log_retention_days       = 14
}
