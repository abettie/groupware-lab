mock_provider "aws" {}

variables {
  account_id             = "000000000000"
  identifier             = "gwlab"
  engine_version         = "18"
  instance_class         = "db.t4g.micro"
  allocated_storage      = 20
  subnet_ids             = ["subnet-private-a", "subnet-private-b"]
  vpc_security_group_ids = ["sg-db"]
  backup_retention_days  = 35
  log_retention_days     = 14
}

run "database" {
  command = plan

  module {
    source = "../../modules/database"
  }

  assert {
    condition = (
      aws_db_instance.this.publicly_accessible == false &&
      aws_db_instance.this.storage_encrypted == true &&
      aws_db_instance.this.storage_type == "gp3" &&
      aws_db_instance.this.engine_lifecycle_support == "open-source-rds-extended-support-disabled" &&
      aws_db_instance.this.iam_database_authentication_enabled == false
    )
    error_message = "DB の公開、暗号化、認証の設定が違う"
  }

  assert {
    condition     = aws_db_instance.this.ca_cert_identifier == "rds-ca-rsa2048-g1"
    error_message = "アプリに渡す CA と違う"
  }

  assert {
    condition = (
      aws_db_instance.this.db_subnet_group_name == "gwlab" &&
      toset(aws_db_subnet_group.this[0].subnet_ids) == toset(var.subnet_ids) &&
      toset(aws_db_instance.this.vpc_security_group_ids) == toset(["sg-db"])
    )
    error_message = "渡した subnet と security group に置いていない"
  }

  assert {
    condition = (
      aws_db_instance.this.manage_master_user_password == true &&
      aws_db_instance.this.password == null
    )
    error_message = "password を terraform が持っている"
  }

  assert {
    condition = { for p in aws_db_parameter_group.this.parameter : p.name => p.value } == {
      "rds.force_ssl"              = "1"
      "log_connections"            = "authorization"
      "log_disconnections"         = "1"
      "log_error_verbosity"        = "terse"
      "log_min_error_statement"    = "panic"
      "log_statement"              = "none"
      "log_min_duration_statement" = "-1"
    }
    error_message = "parameter group の値が違う"
  }

  assert {
    condition = (
      aws_cloudwatch_log_group.this[0].name == "/aws/rds/instance/gwlab/postgresql" &&
      toset(aws_db_instance.this.enabled_cloudwatch_logs_exports) == toset(["postgresql"])
    )
    error_message = "log の送り先が違う"
  }
}

run "no_log_export" {
  command = plan

  module {
    source = "../../modules/database"
  }

  variables {
    log_retention_days = null
  }

  assert {
    condition = (
      length(aws_cloudwatch_log_group.this) == 0 &&
      length(coalesce(aws_db_instance.this.enabled_cloudwatch_logs_exports, [])) == 0
    )
    error_message = "log を送っている"
  }
}

run "rejects_skip_final_snapshot" {
  command = plan

  module {
    source = "../../modules/database"
  }

  variables {
    skip_final_snapshot = true
  }

  expect_failures = [var.skip_final_snapshot]
}

run "rejects_delete_automated_backups" {
  command = plan

  module {
    source = "../../modules/database"
  }

  variables {
    delete_automated_backups = true
  }

  expect_failures = [var.delete_automated_backups]
}

run "rejects_no_backup" {
  command = plan

  module {
    source = "../../modules/database"
  }

  variables {
    backup_retention_days = 0
  }

  expect_failures = [var.backup_retention_days]
}

run "rejects_too_long_backup" {
  command = plan

  module {
    source = "../../modules/database"
  }

  variables {
    backup_retention_days = 36
  }

  expect_failures = [var.backup_retention_days]
}
