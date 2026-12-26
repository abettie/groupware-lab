module "storage" {
  source = "../../modules/storage"

  bucket_name = "gwlab-files"
  # Floci の endpoint は HTTP
  require_tls         = false
  force_destroy       = true
  deletion_protection = false
}

module "database" {
  source = "../../modules/database"

  identifier        = "gwlab"
  engine_version    = "18.7"
  instance_class    = "db.t4g.micro"
  allocated_storage = 20
  # Floci には VPC の区切りがないので指定しない
  subnet_ids               = null
  vpc_security_group_ids   = null
  backup_retention_days    = 0
  log_retention_days       = null
  deletion_protection      = false
  skip_final_snapshot      = true
  delete_automated_backups = true
}
