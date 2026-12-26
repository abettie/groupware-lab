terraform {
  required_providers {
    aws = {
      source = "hashicorp/aws"
    }
  }
}

locals {
  major_version = split(".", var.engine_version)[0]
  log_parameters = {
    log_connections    = "authorization"
    log_disconnections = "1"
    # error の DETAIL には行の値が、失敗した文には入力した値が入るので、log に残さない
    log_error_verbosity        = "terse"
    log_min_error_statement    = "panic"
    log_statement              = "none"
    log_min_duration_statement = "-1"
  }
}

resource "aws_db_parameter_group" "this" {
  name   = "${var.identifier}-postgres${local.major_version}"
  family = "postgres${local.major_version}"

  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }

  dynamic "parameter" {
    for_each = local.log_parameters

    content {
      name  = parameter.key
      value = parameter.value
    }
  }

  # major の更新では、新しい group を作ってから古いものを消す
  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_db_subnet_group" "this" {
  count = var.subnet_ids == null ? 0 : 1

  name       = var.identifier
  subnet_ids = var.subnet_ids
}

# RDS に作らせると保持が無期限になるので、先に作る
resource "aws_cloudwatch_log_group" "this" {
  count = var.log_retention_days == null ? 0 : 1

  name              = "/aws/rds/instance/${var.identifier}/postgresql"
  retention_in_days = var.log_retention_days
}

resource "aws_db_instance" "this" {
  identifier            = var.identifier
  engine                = "postgres"
  engine_version        = var.engine_version
  instance_class        = var.instance_class
  allocated_storage     = var.allocated_storage
  max_allocated_storage = var.max_allocated_storage
  storage_type          = "gp3"
  storage_encrypted     = true
  multi_az              = var.multi_az

  # 標準サポートが終わった後の追加料金を避ける
  engine_lifecycle_support   = "open-source-rds-extended-support-disabled"
  auto_minor_version_upgrade = true
  apply_immediately          = var.apply_immediately

  # password は RDS が Secrets Manager に作る。terraform と state には置かない
  username                            = var.master_username
  manage_master_user_password         = true
  iam_database_authentication_enabled = false

  parameter_group_name   = aws_db_parameter_group.this.name
  db_subnet_group_name   = one(aws_db_subnet_group.this[*].name)
  vpc_security_group_ids = var.vpc_security_group_ids
  publicly_accessible    = false
  # アプリに渡す CA と合わせる
  ca_cert_identifier = "rds-ca-rsa2048-g1"

  # UTC。日本時間の 2:00 と、日曜の 3:00
  backup_window      = "17:00-17:30"
  maintenance_window = "sat:18:00-sat:18:30"

  enabled_cloudwatch_logs_exports = var.log_retention_days == null ? [] : ["postgresql"]

  backup_retention_period   = var.backup_retention_days
  copy_tags_to_snapshot     = true
  delete_automated_backups  = var.delete_automated_backups
  deletion_protection       = var.deletion_protection
  skip_final_snapshot       = var.skip_final_snapshot
  final_snapshot_identifier = var.skip_final_snapshot ? null : "${var.identifier}-final"

  depends_on = [aws_cloudwatch_log_group.this]
}

# RDS の削除防止は apply の途中でしか止まらないので、消す、作り直す plan をここで止める
resource "terraform_data" "protection" {
  count = var.deletion_protection ? 1 : 0

  triggers_replace = aws_db_instance.this.id

  lifecycle {
    prevent_destroy = true
  }
}
