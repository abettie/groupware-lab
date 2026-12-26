output "policy_arns" {
  value = { for key, policy in aws_iam_policy.this : key => policy.arn }
}

# dev と prod の root の policy をテストで確かめるために出す
output "policy_documents" {
  value = { for key, policy in aws_iam_policy.this : key => policy.policy }
}
