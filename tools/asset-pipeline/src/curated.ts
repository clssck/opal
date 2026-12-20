/**
 * Hand-maintained search metadata that the upstream icon files do not carry.
 *
 * Why it exists: official packs name icons by long product names ("Amazon Simple Storage Service") while people
 * search by what they type in diagrams ("s3", "lambda", "serverless", "gke"). Everything here only adds
 * names or search words; it never changes artwork. Keys are slugs of the upstream name (see slugify).
 */

export interface Curated {
	/** Replaces the display name (and therefore its search words). Slugs/keys are NOT affected. */
	name?: string;
	tags: string[];
}

/** AWS services, keyed by slug of the official name derived from the file name. */
export const AWS_CURATED: Record<string, Curated> = {
	"aws-lambda": { tags: ["serverless", "function", "faas"] },
	"amazon-simple-storage-service": {
		name: "Amazon S3",
		tags: ["s3", "bucket", "object", "storage", "simple storage service"],
	},
	"amazon-simple-storage-service-glacier": {
		name: "Amazon S3 Glacier",
		tags: ["s3", "glacier", "archive", "cold", "storage"],
	},
	"amazon-s3-on-outposts": { tags: ["s3", "bucket"] },
	"amazon-ec2": { tags: ["vm", "virtual machine", "instance", "server", "compute", "elastic compute cloud"] },
	"amazon-elastic-container-service": {
		name: "Amazon ECS",
		tags: ["elastic container service", "container", "docker"],
	},
	"amazon-elastic-kubernetes-service": {
		name: "Amazon EKS",
		tags: ["elastic kubernetes service", "kubernetes", "k8s", "container"],
	},
	"amazon-elastic-container-registry": {
		name: "Amazon ECR",
		tags: ["elastic container registry", "registry", "docker", "image"],
	},
	"amazon-virtual-private-cloud": { name: "Amazon VPC", tags: ["virtual private cloud", "network", "subnet"] },
	"aws-identity-and-access-management": {
		name: "AWS IAM",
		tags: ["identity and access management", "permissions", "roles", "policies", "security"],
	},
	"elastic-load-balancing": { tags: ["elb", "alb", "nlb", "load balancer", "networking"] },
	"amazon-dynamodb": { tags: ["ddb", "nosql", "database", "key value"] },
	"amazon-rds": { tags: ["relational database service", "sql", "database", "mysql", "postgres"] },
	"amazon-aurora": { tags: ["sql", "database", "mysql", "postgres", "rds"] },
	"amazon-cloudfront": { tags: ["cdn", "content delivery", "edge"] },
	"amazon-route-53": { tags: ["dns", "domain", "networking"] },
	"amazon-simple-notification-service": {
		name: "Amazon SNS",
		tags: ["simple notification service", "pubsub", "notifications", "messaging"],
	},
	"amazon-simple-queue-service": { name: "Amazon SQS", tags: ["simple queue service", "queue", "messaging"] },
	"amazon-api-gateway": { tags: ["apigw", "rest", "http", "api"] },
	"aws-step-functions": { tags: ["workflow", "state machine", "orchestration", "serverless"] },
	"amazon-eventbridge": { tags: ["events", "event bus", "serverless"] },
	"amazon-kinesis": { tags: ["streaming", "streams", "data"] },
	"amazon-kinesis-data-streams": { tags: ["streaming", "kinesis"] },
	"amazon-data-firehose": { tags: ["kinesis", "firehose", "streaming", "delivery"] },
	"amazon-redshift": { tags: ["data warehouse", "sql", "analytics"] },
	"aws-glue": { tags: ["etl", "data catalog", "analytics"] },
	"amazon-athena": { tags: ["sql", "query", "analytics", "s3"] },
	"amazon-cloudwatch": { tags: ["monitoring", "logs", "metrics", "alarms", "observability"] },
	"aws-cloudformation": { tags: ["iac", "infrastructure as code", "stack", "template"] },
	"aws-cloudtrail": { tags: ["audit", "logging"] },
	"aws-key-management-service": { name: "AWS KMS", tags: ["key management service", "encryption", "keys"] },
	"amazon-elastic-block-store": { name: "Amazon EBS", tags: ["elastic block store", "volume", "disk", "storage"] },
	"amazon-efs": { tags: ["elastic file system", "nfs", "file", "storage"] },
	"amazon-elasticache": { tags: ["redis", "memcached", "cache"] },
	"amazon-opensearch-service": { tags: ["elasticsearch", "search", "opensearch"] },
	"amazon-managed-streaming-for-apache-kafka": {
		name: "Amazon MSK",
		tags: ["managed streaming for apache kafka", "kafka", "streaming"],
	},
	"amazon-sagemaker": { tags: ["ml", "machine learning", "training"] },
	"aws-fargate": { tags: ["serverless", "container", "ecs", "eks"] },
	"amazon-cognito": { tags: ["auth", "authentication", "login", "users", "identity"] },
	"aws-secrets-manager": { tags: ["secrets", "credentials", "security"] },
	"aws-waf": { tags: ["web application firewall", "firewall", "security"] },
	"amazon-guardduty": { tags: ["threat detection", "security"] },
	"aws-systems-manager": { tags: ["ssm", "parameter store", "management"] },
	"aws-elastic-beanstalk": { tags: ["paas", "deploy", "compute"] },
	"aws-codepipeline": { tags: ["ci", "cd", "cicd", "pipeline", "devops"] },
	"aws-codebuild": { tags: ["ci", "build", "devops"] },
	"aws-transit-gateway": { tags: ["tgw", "networking", "routing"] },
	"aws-direct-connect": { tags: ["dx", "networking", "hybrid"] },
	"aws-snowball": { tags: ["data transfer", "migration", "edge"] },
	"amazon-lightsail": { tags: ["vps", "compute", "simple"] },
	"amazon-bedrock": { tags: ["genai", "llm", "ai", "foundation models"] },
};

/** Azure services, keyed by slug of the name derived from the file name. */
export const AZURE_CURATED: Record<string, Curated> = {
	"virtual-machines": { tags: ["vm", "compute", "server"] },
	"kubernetes-services": { tags: ["aks", "kubernetes", "k8s", "container"] },
	"function-apps": { tags: ["functions", "serverless", "faas"] },
	"app-services": { tags: ["web app", "paas", "webapp"] },
	"storage-accounts": { tags: ["blob", "storage", "s3"] },
	"sql-database": { tags: ["sql", "database", "mssql"] },
	"azure-cosmos-db": { tags: ["cosmos", "nosql", "database"] },
	"virtual-networks": { tags: ["vnet", "network"] },
	"load-balancers": { tags: ["lb", "networking"] },
	"application-gateways": { tags: ["appgw", "networking", "waf"] },
	"key-vaults": { tags: ["secrets", "keys", "certificates", "security"] },
	"event-hubs": { tags: ["kafka", "streaming", "events"] },
	"service-bus": { tags: ["queue", "messaging", "topics"] },
	"container-registries": { tags: ["acr", "docker", "registry"] },
	"azure-active-directory": { tags: ["aad", "entra", "identity", "auth"] },
	"azure-synapse-analytics": { tags: ["synapse", "data warehouse", "analytics"] },
	"data-factories": { tags: ["adf", "etl", "pipelines"] },
	"api-management-services": { tags: ["apim", "api", "gateway"] },
	monitor: { tags: ["monitoring", "metrics", "logs", "observability"] },
};

/** Google Cloud core products, keyed by the product folder name in the official zip. */
export const GCP_CORE_CURATED: Record<string, Curated> = {
	GKE: { name: "Google Kubernetes Engine", tags: ["gke", "kubernetes", "k8s", "container"] },
	SecOps: { name: "Google Security Operations", tags: ["secops", "siem", "chronicle", "security"] },
	"Security Operations": { name: "Google Security Operations", tags: ["secops", "siem", "chronicle", "security"] },
	"Cloud Storage": { tags: ["gcs", "bucket", "object", "storage"] },
	BigQuery: { tags: ["bq", "data warehouse", "sql", "analytics"] },
	"Cloud Run": { tags: ["serverless", "container"] },
	"Compute Engine": { tags: ["gce", "vm", "virtual machine", "compute"] },
	"Cloud SQL": { tags: ["sql", "mysql", "postgres", "database"] },
	"Cloud Spanner": { tags: ["spanner", "database", "sql"] },
	"Vertex AI": { tags: ["ml", "machine learning", "genai"] },
	"Distributed Cloud": { name: "Google Distributed Cloud", tags: ["gdc", "hybrid", "edge"] },
	"Security Command Center": { tags: ["scc", "security"] },
};

/**
 * Products that Google files under a generic category icon (from the "Product icons" PDF linked from
 * cloud.google.com/icons), keyed by the category folder name. They become search words on the category icon,
 * so "pubsub" or "dataflow" lead to the Data Analytics icon Google prescribes for them.
 */
export const GCP_CATEGORY_PRODUCTS: Record<string, string[]> = {
	"AI _ Machine Learning": [
		"automl",
		"vision api",
		"natural language api",
		"translation api",
		"dialogflow",
		"document ai",
		"speech to text",
		"text to speech",
		"tpu",
		"ai platform",
		"recommendations ai",
	],
	Agents: ["conversational agents", "agent assist", "contact center", "customer engagement suite"],
	"Business Intelligence": ["looker studio"],
	Compute: ["batch", "vmware engine", "os config", "migrate to virtual machines"],
	Containers: ["knative", "backup for gke", "migrate to containers"],
	"Data Analytics": [
		"pubsub",
		"pub/sub",
		"dataflow",
		"dataproc",
		"dataplex",
		"dataprep",
		"datastream",
		"composer",
		"data fusion",
		"data catalog",
		"biglake",
		"analytics hub",
		"dlp",
	],
	Databases: ["bigtable", "datastore", "firestore", "memorystore", "redis", "database migration service"],
	"Developer Tools": [
		"cloud code",
		"cloud scheduler",
		"cloud shell",
		"cloud tasks",
		"cloud workstations",
		"deployment manager",
	],
	DevOps: ["artifact registry", "cloud build", "cloud deploy", "container registry", "ci", "cd"],
	"Hybrid & Multicloud": ["anthos"],
	"Integration Services": [
		"api gateway",
		"endpoints",
		"eventarc",
		"workflows",
		"application integration",
		"connectors",
	],
	"Management Tools": ["carbon footprint", "producer portal"],
	Networking: [
		"cloud armor",
		"cdn",
		"dns",
		"interconnect",
		"load balancing",
		"nat",
		"router",
		"vpn",
		"vpc",
		"virtual private cloud",
		"service mesh",
		"private service connect",
	],
	Observability: ["logging", "monitoring", "trace", "profiler", "error reporting", "audit logs"],
	Operations: ["backup and dr", "app hub", "capacity planner"],
	"Security Identity": [
		"kms",
		"hsm",
		"secret manager",
		"iam",
		"identity aware proxy",
		"iap",
		"binary authorization",
		"certificate authority service",
		"recaptcha",
		"web security scanner",
	],
	"Serverless Computing": ["app engine", "cloud functions", "functions", "faas"],
	Storage: ["filestore", "persistent disk", "local ssd", "storage transfer service", "netapp volumes", "parallelstore"],
	"Web & Mobile": ["firebase"],
};

/** Display names for GCP category folders whose folder name is not how Google writes the category. */
export const GCP_CATEGORY_NAMES: Record<string, string> = {
	"AI _ Machine Learning": "AI / Machine Learning",
	"Security Identity": "Security & Identity",
};

/** kubernetes/community icon file stems (`icons/svg/**\/labeled/<stem>.svg`) to the Kubernetes API names. */
export const K8S_NAMES: Record<string, { name: string; kind: string }> = {
	api: { name: "API Server", kind: "control plane" },
	"c-c-m": { name: "Cloud Controller Manager", kind: "control plane" },
	"c-m": { name: "Controller Manager", kind: "control plane" },
	"k-proxy": { name: "kube-proxy", kind: "control plane" },
	kubelet: { name: "Kubelet", kind: "control plane" },
	sched: { name: "Scheduler", kind: "control plane" },
	ca: { name: "Cluster Autoscaler", kind: "infrastructure" },
	"control-plane": { name: "Control Plane", kind: "infrastructure" },
	node: { name: "Node", kind: "infrastructure" },
	etcd: { name: "etcd", kind: "infrastructure" },
	"c-role": { name: "ClusterRole", kind: "resource" },
	cm: { name: "ConfigMap", kind: "resource" },
	crb: { name: "ClusterRoleBinding", kind: "resource" },
	crd: { name: "CustomResourceDefinition", kind: "resource" },
	cronjob: { name: "CronJob", kind: "resource" },
	deploy: { name: "Deployment", kind: "resource" },
	ds: { name: "DaemonSet", kind: "resource" },
	ep: { name: "Endpoints", kind: "resource" },
	group: { name: "Group", kind: "resource" },
	hpa: { name: "HorizontalPodAutoscaler", kind: "resource" },
	ing: { name: "Ingress", kind: "resource" },
	job: { name: "Job", kind: "resource" },
	limits: { name: "LimitRange", kind: "resource" },
	netpol: { name: "NetworkPolicy", kind: "resource" },
	ns: { name: "Namespace", kind: "resource" },
	pod: { name: "Pod", kind: "resource" },
	psp: { name: "PodSecurityPolicy", kind: "resource" },
	pv: { name: "PersistentVolume", kind: "resource" },
	pvc: { name: "PersistentVolumeClaim", kind: "resource" },
	quota: { name: "ResourceQuota", kind: "resource" },
	rb: { name: "RoleBinding", kind: "resource" },
	role: { name: "Role", kind: "resource" },
	rs: { name: "ReplicaSet", kind: "resource" },
	sa: { name: "ServiceAccount", kind: "resource" },
	sc: { name: "StorageClass", kind: "resource" },
	secret: { name: "Secret", kind: "resource" },
	sts: { name: "StatefulSet", kind: "resource" },
	svc: { name: "Service", kind: "resource" },
	user: { name: "User", kind: "resource" },
	vol: { name: "Volume", kind: "resource" },
	vpa: { name: "VerticalPodAutoscaler", kind: "resource" },
};

/** Category synonyms shared by AWS/Azure/GCP, keyed by lowercase category display name. */
export const CATEGORY_SYNONYMS: Record<string, string[]> = {
	"artificial intelligence": ["ai", "ml", "machine learning"],
	"ai + machine learning": ["ai", "ml", "machine learning"],
	"ai / machine learning": ["ai", "ml"],
	databases: ["database", "db"],
	containers: ["container"],
	"networking & content delivery": ["network", "networking", "cdn"],
	"security, identity & compliance": ["security", "identity"],
	"internet of things": ["iot"],
	"developer tools": ["devops"],
	"management & governance": ["management", "governance", "monitoring"],
	"application integration": ["integration", "messaging"],
};
