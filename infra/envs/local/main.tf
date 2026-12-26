module "storage" {
  source = "../../modules/storage"

  bucket_name = "gwlab-files"
  # Floci の endpoint は HTTP
  require_tls   = false
  force_destroy = true
}

module "database" {
  source = "../../modules/database"

  identifier        = "gwlab"
  engine_version    = "18.7"
  instance_class    = "db.t4g.micro"
  allocated_storage = 20
  # Floci には VPC の区切りがないので指定しない
  db_subnet_group_name   = null
  vpc_security_group_ids = null
  backup_retention_days  = 0
  deletion_protection    = false
  skip_final_snapshot    = true
}
