// Use service names as search aliases for ordinary OSS symbols. The AI supplies labels only.
export const iconGroups = ['AWS', 'System', 'Dev', 'Work'] as const;
type Preset = [key: string, label: string, aliases: string, group: (typeof iconGroups)[number], color?: string];

export const iconPresets: Preset[] = [
  ['tabler:packages', 'Amazon ECS', 'ecs | elastic container service', 'AWS', '#bb5109'],
  ['tabler:load-balancer', 'ALB / ELB', 'alb | elb | nlb | load balancer', 'AWS', '#7140b6'],
  ['mdi:database', 'Amazon RDS', 'rds aurora relational db', 'AWS', '#2657b6'],
  ['mdi:chart-line', 'CloudWatch', 'cloudwatch monitoring logs metrics', 'AWS', '#b02c67'],
  ['mdi:bucket-outline', 'Amazon S3', 's3 bucket object storage', 'AWS', '#287244'],
  ['mdi:server', 'Amazon EC2', 'ec2 virtual server instance', 'AWS', '#bb5109'],
  ['tabler:container', 'AWS Fargate', 'fargate container serverless', 'AWS', '#bb5109'],
  ['mdi:package-variant-closed', 'Amazon ECR', 'ecr registry container image', 'AWS', '#bb5109'],
  ['mdi:aws', 'AWS', 'amazon web services', 'AWS'],
  ['mdi:lambda', 'AWS Lambda', 'lambda function serverless', 'AWS', '#bb5109'],
  ['mdi:cloud-lock-outline', 'Amazon VPC', 'vpc subnet network', 'AWS', '#7140b6'],
  ['mdi:dns', 'Route 53', 'route53 dns', 'AWS', '#7140b6'],
  ['mdi:earth', 'CloudFront', 'cloudfront cdn', 'AWS', '#7140b6'],
  ['mdi:api', 'API Gateway', 'apigateway api gateway', 'AWS', '#7140b6'],
  ['mdi:database-clock', 'DynamoDB', 'dynamodb nosql', 'AWS', '#2657b6'],
  ['tabler:message-forward', 'Amazon SQS', 'sqs queue message', 'AWS', '#b02c67'],
  ['mdi:shield-key-outline', 'AWS IAM', 'iam permissions policy', 'AWS'],
  ['mdi:harddisk', 'EBS / EFS', 'ebs efs volume storage', 'AWS', '#287244'],
  ['mdi:account-circle-outline', 'User', 'user customer client end-user', 'System'],
  ['tabler:browser', 'Browser', 'browser frontend web ui', 'System'],
  ['mdi:devices', 'Device', 'device pc computer desktop', 'System'],
  ['tabler:device-mobile', 'Mobile', 'smartphone mobile app phone', 'System'],
  ['mdi:server-network', 'Server', 'server host backend', 'System'],
  ['tabler:database', 'Database', 'db database sql', 'System', '#2657b6'],
  ['tabler:api', 'API', 'api backend service', 'System'],
  ['mdi:cloud-outline', 'Cloud', 'cloud internet', 'System'],
  ['mdi:lan', 'Network', 'network lan subnet router', 'System'],
  ['mdi:shield-check-outline', 'Auth', 'authentication authorization auth login security', 'System'],
  ['mdi:folder-outline', 'Storage', 'storage folder file', 'System'],
  ['mdi:cached', 'Cache', 'cache', 'System'],
  ['simple:cloudflare', 'Cloudflare', 'workers cloudflare', 'Dev', '#b44609'],
  ['simple:googlecloud', 'Google Cloud', 'gcp google cloud', 'Dev'],
  ['tabler:brand-azure', 'Microsoft Azure', 'azure', 'Dev'],
  ['simple:docker', 'Docker', 'docker container', 'Dev'],
  ['simple:kubernetes', 'Kubernetes', 'k8s eks gke kubernetes', 'Dev'],
  ['simple:github', 'GitHub', 'github git repository', 'Dev'],
  ['simple:gitlab', 'GitLab', 'gitlab git', 'Dev'],
  ['simple:postgresql', 'PostgreSQL', 'postgres postgresql', 'Dev'],
  ['simple:mysql', 'MySQL', 'mysql', 'Dev'],
  ['simple:redis', 'Redis', 'redis elasticache', 'Dev'],
  ['simple:nginx', 'NGINX', 'nginx proxy', 'Dev'],
  ['simple:nodedotjs', 'Node.js', 'nodejs node.js', 'Dev'],
  ['simple:python', 'Python', 'python', 'Dev'],
  ['simple:react', 'React', 'react', 'Dev'],
  ['mdi:robot-outline', 'AI', 'ai llm chatbot', 'Dev'],
  ['mdi:account-group-outline', 'Team', 'team organization member group', 'Work'],
  ['mdi:email-outline', 'Email', 'mail email e-mail notification send', 'Work'],
  ['mdi:calendar-month-outline', 'Calendar', 'schedule date calendar meeting', 'Work'],
  ['mdi:format-list-checks', 'Task', 'issue task todo', 'Work'],
  ['mdi:file-document-outline', 'Document', 'doc document file report', 'Work'],
  ['mdi:office-building-outline', 'Company', 'office company organization building', 'Work'],
  ['mdi:cart-outline', 'Cart', 'cart order purchase shop', 'Work'],
  ['mdi:credit-card-outline', 'Payment', 'card payment billing checkout', 'Work'],
  ['mdi:truck-outline', 'Delivery', 'shipping delivery logistics', 'Work'],
  ['mdi:chat-outline', 'Chat', 'chat conversation message', 'Work'],
  ['mdi:lightbulb-outline', 'Idea', 'idea bulb suggestion proposal', 'Work'],
  ['mdi:clipboard-check-outline', 'Approval', 'approve review request check', 'Work'],
];

export const normalizeIconSearch = (value: string) => value.normalize('NFKC').toLowerCase().trim();

const matches = iconPresets.map(([key, label, aliases, , color]) => ({
  key,
  color,
  terms: [label, ...aliases.split(aliases.includes('|') ? '|' : ' ')].map(normalizeIconSearch),
}));

export function architectureIcon(label: string) {
  const value = normalizeIconSearch(label).replace(/^aws\s+(?=\S)/, '');
  const words = new Set(value.split(/[^a-z0-9]+/));
  const exact = matches.find(({ terms }) => terms.includes(value));
  if (exact) return exact;
  // Word boundaries keep "db" out of DynamoDB and "ecs" out of specs.
  return (
    matches.find(({ terms }) => terms.some((term) => /^[a-z0-9]+$/.test(term) && words.has(term))) ??
    matches.find(({ terms }) => terms.some((term) => term.length > 1 && !/^[a-z0-9]+$/.test(term) && value.includes(term)))
  );
}

// Expand common terms across the entire library, including variants in other packs.
const synonyms: Record<string, string> = {
  db: 'database',
  srv: 'server',
  customer: 'user',
  client: 'user',
  notification: 'bell',
  alert: 'bell',
  email: 'mail',
  dir: 'folder',
  doc: 'file',
  idea: 'bulb',
  house: 'home',
  config: 'settings',
  time: 'clock',
  location: 'map',
  graph: 'chart',
  security: 'shield',
  phone: 'mobile',
  company: 'building',
  office: 'building',
  picture: 'image',
  photo: 'image',
  pc: 'laptop',
  shop: 'cart',
  order: 'cart',
  team: 'group',
};

export function iconSearchMatcher(query: string) {
  const terms = normalizeIconSearch(query)
    .split(/\s+/)
    .filter(Boolean)
    .map((term) => (/^[a-z0-9]{1,3}$/.test(term) ? new RegExp('(?:^|[^a-z0-9])' + term + '(?:$|[^a-z0-9])') : term));
  return (search: string) =>
    terms.every((term) => {
      if (term instanceof RegExp) return term.test(search);
      return search.includes(term) || (Object.hasOwn(synonyms, term) && search.includes(synonyms[term]));
    });
}
