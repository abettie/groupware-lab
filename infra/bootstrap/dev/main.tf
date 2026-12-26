module "state" {
  source = "../../modules/state"

  environment = local.environment
  account_id  = var.account_id
}
