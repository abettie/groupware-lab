# 別の環境用のアカウントに apply しないように、bootstrap が作った印を確かめる
data "aws_ssm_parameter" "environment" {
  name = "/gwlab/environment"

  lifecycle {
    postcondition {
      condition     = self.insecure_value == local.environment
      error_message = "この AWS アカウントは ${local.environment} 用ではない。"
    }
  }
}

module "network" {
  source = "../../modules/network"

  name     = "gwlab"
  vpc_cidr = local.vpc_cidr
  az_ids   = local.az_ids

  # -target を指定しても、印の検査が外れないようにする
  depends_on = [data.aws_ssm_parameter.environment]
}

module "database" {
  source = "../../modules/database"

  identifier               = "gwlab"
  engine_version           = "18"
  instance_class           = local.db_instance_class
  allocated_storage        = 20
  max_allocated_storage    = local.db_max_allocated_storage
  multi_az                 = local.db_multi_az
  subnet_ids               = module.network.private_subnet_ids
  vpc_security_group_ids   = [module.network.security_group_ids.db]
  backup_retention_days    = local.backup_retention_days
  log_retention_days       = local.log_retention_days
  deletion_protection      = local.protect_data
  skip_final_snapshot      = !local.protect_data
  delete_automated_backups = !local.protect_data
  apply_immediately        = !local.protect_data

  depends_on = [data.aws_ssm_parameter.environment]
}

module "storage" {
  source = "../../modules/storage"

  bucket_name         = "gwlab-files-${local.environment}-${var.account_id}"
  deletion_protection = local.protect_data
  force_destroy       = !local.protect_data

  cors_allowed_origins = ["https://${var.domain}"]

  depends_on = [data.aws_ssm_parameter.environment]
}

module "mail" {
  source = "../../modules/mail"

  name   = "gwlab"
  domain = var.domain

  depends_on = [data.aws_ssm_parameter.environment]
}

module "permissions" {
  source = "../../modules/permissions"

  name                       = "gwlab"
  files_bucket_arn           = module.storage.arn
  mail_sender_address        = module.mail.sender_address
  mail_configuration_set_arn = module.mail.configuration_set_arn

  depends_on = [data.aws_ssm_parameter.environment]
}
