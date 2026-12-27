module "storage" {
  source = "../../modules/storage"

  bucket_name = "gwlab-files"
  # Floci の endpoint は HTTP
  require_tls         = false
  force_destroy       = true
  deletion_protection = false

  # 画面の開発 server と ALB。up と app が同じ値を渡す
  cors_allowed_origins = [var.app_origin, "http://127.0.0.1:${var.alb_http_port}"]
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

# modules/mail は domain の identity 用で、Floci では domain が検証されず送れないので使わない
resource "aws_sesv2_configuration_set" "mail" {
  configuration_set_name = "gwlab"
}

resource "aws_sesv2_email_identity" "sender" {
  email_identity         = "no-reply@groupware.example.com"
  configuration_set_name = aws_sesv2_configuration_set.mail.configuration_set_name
}

module "permissions" {
  source = "../../modules/permissions"

  name                       = "gwlab"
  files_bucket_arn           = module.storage.arn
  mail_sender_address        = aws_sesv2_email_identity.sender.email_identity
  mail_configuration_set_arn = aws_sesv2_configuration_set.mail.arn
  restrict_mail_sender       = false
  # Floci は s3:ObjectCreationOperation を評価できず、分割送信の開始を拒否する
  restrict_multipart_upload = false
}
