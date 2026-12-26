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
