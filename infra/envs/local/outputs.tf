output "files_bucket" {
  value = module.storage.name
}

output "db_address" {
  value = module.database.address
}

output "db_port" {
  value = module.database.port
}

output "db_master_user_secret_arn" {
  value = module.database.master_user_secret_arn
}

output "db_engine_version" {
  value = module.database.engine_version
}

output "app" {
  value = one([for api in module.api : {
    cluster_name     = api.cluster_name
    service_name     = api.service_name
    target_group_arn = api.target_group_arn
  }])
}

output "mail_sender_address" {
  value = aws_sesv2_email_identity.sender.email_identity
}

output "worker" {
  value = one([for worker in module.worker : {
    cluster_name = worker.cluster_name
    service_name = worker.service_name
  }])
}

output "ops" {
  value = one([for ops in module.ops : {
    task_family    = ops.task_family
    log_group_name = ops.log_group_name
  }])
}
