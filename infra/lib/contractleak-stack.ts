import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import type { Construct } from 'constructs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const LAMBDAS_DIR = path.join(REPO_ROOT, 'lambdas');

export interface ContractLeakStackProps extends StackProps {
  bedrockModelId?: string;
  budgetEmail?: string;
  budgetLimitUsd?: number;
  allowedOrigins?: string[];
  appBaseUrl?: string;
  demoAsOf?: string;
  cognitoDomainPrefix?: string;
  reminderEmail?: string;
  confirmConfidenceThreshold?: number;
}

export class ContractLeakStack extends Stack {
  constructor(scope: Construct, id: string, props: ContractLeakStackProps = {}) {
    super(scope, id, props);

    const bedrockModelId = props.bedrockModelId ?? 'anthropic.claude-3-5-sonnet-20241022-v2:0';
    const demoAsOf = props.demoAsOf ?? '2026-12-17';
    const appBaseUrl = props.appBaseUrl ?? 'http://localhost:5173';
    const allowedOrigins = props.allowedOrigins ?? [appBaseUrl];

    // ---- Encryption key -----------------------------------------------------
    const key = new kms.Key(this, 'ContractLeakKey', {
      alias: 'alias/contractleak',
      description: 'ContractLeak data encryption key (S3 documents, DynamoDB)',
      enableKeyRotation: true,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // ---- Private document bucket --------------------------------------------
    const documentsBucket = new s3.Bucket(this, 'DocumentsBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: key,
      enforceSSL: true,
      versioned: false,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
      cors: [
        {
          allowedOrigins,
          allowedMethods: [s3.HttpMethods.PUT, s3.HttpMethods.GET, s3.HttpMethods.HEAD],
          allowedHeaders: ['*'],
          exposedHeaders: ['ETag'],
          maxAge: 3000,
        },
      ],
    });

    // ---- DynamoDB single table (§11.2 access patterns) ------------------------
    const table = new dynamodb.Table(this, 'ContractLeakTable', {
      tableName: 'ContractLeakTable',
      partitionKey: { name: 'PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: key,
      pointInTimeRecovery: true,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const addGsi = (indexName: string, pk: string, sk: string) =>
      table.addGlobalSecondaryIndex({
        indexName,
        partitionKey: { name: pk, type: dynamodb.AttributeType.STRING },
        sortKey: { name: sk, type: dynamodb.AttributeType.STRING },
        projectionType: dynamodb.ProjectionType.ALL,
      });
    addGsi('GSI1', 'gsi1pk', 'gsi1sk'); // findings by vendor/status
    addGsi('GSI2', 'gsi2pk', 'gsi2sk'); // documents by sha256
    addGsi('GSI3', 'gsi3pk', 'gsi3sk'); // contracts by notice deadline
    addGsi('GSI4', 'gsi4pk', 'gsi4sk'); // invoices by vendor + period
    addGsi('GSI5', 'gsi5pk', 'gsi5sk'); // sparse reminders due index

    // ---- Cognito (hosted UI, single org per user) ----------------------------
    const userPool = new cognito.UserPool(this, 'UserPool', {
      selfSignUpEnabled: true,
      signInAliases: { email: true },
      autoVerify: { email: true },
      standardAttributes: { email: { required: true, mutable: false } },
      customAttributes: {
        org_id: new cognito.StringAttribute({ mutable: true }),
      },
      passwordPolicy: { minLength: 10, requireLowercase: true, requireUppercase: true, requireDigits: true, requireSymbols: false },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const domainPrefix = props.cognitoDomainPrefix ?? `contractleak-${this.account}`;
    const domain = userPool.addDomain('HostedUiDomain', {
      cognitoDomain: { domainPrefix },
    });
    const callbackUrls = [`${appBaseUrl}/callback`, 'http://localhost:5173/callback'];
    const logoutUrls = [`${appBaseUrl}/`, 'http://localhost:5173/'];
    const userPoolClient = userPool.addClient('WebClient', {
      generateSecret: false,
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls,
        logoutUrls,
      },
      supportedIdentityProviders: [cognito.UserPoolClientIdentityProvider.COGNITO],
      preventUserExistenceErrors: true,
      accessTokenValidity: Duration.hours(1),
      idTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.days(7),
    });

    // ---- Lambdas ---------------------------------------------------------------
    const commonEnv: Record<string, string> = {
      TABLE_NAME: table.tableName,
      DOCUMENTS_BUCKET: documentsBucket.bucketName,
      BEDROCK_MODEL_ID: bedrockModelId,
      DEMO_AS_OF: demoAsOf,
      APP_BASE_URL: appBaseUrl,
      CORS_ORIGIN: allowedOrigins[0] ?? '*',
      CONFIRM_CONFIDENCE_THRESHOLD: String(props.confirmConfidenceThreshold ?? 0.9),
      NODE_OPTIONS: '--enable-source-maps',
    };

    const makeFn = (
      id: string,
      entry: string,
      options: { timeout?: Duration; memorySize?: number; environment?: Record<string, string> } = {},
    ): NodejsFunction =>
      new NodejsFunction(this, id, {
        entry: path.join(LAMBDAS_DIR, 'src', entry),
        handler: 'handler',
        runtime: lambda.Runtime.NODEJS_22_X,
        architecture: lambda.Architecture.ARM_64,
        timeout: options.timeout ?? Duration.seconds(30),
        memorySize: options.memorySize ?? 512,
        environment: { ...commonEnv, ...(options.environment ?? {}) },
        bundling: {
          minify: true,
          sourceMap: true,
          target: 'node22',
          externalModules: [],
          forceDockerBundling: false,
        },
      });

    const apiFn = makeFn('ApiFn', 'api/handler.ts', { timeout: Duration.seconds(29), memorySize: 512 });
    const validateFn = makeFn('ValidateFn', 'pipeline/validate.ts');
    const textractFn = makeFn('TextractFn', 'pipeline/textract.ts', {
      timeout: Duration.seconds(320),
      memorySize: 1024,
    });
    const extractFn = makeFn('ExtractFn', 'pipeline/extract.ts', {
      timeout: Duration.seconds(300),
      memorySize: 1024,
    });
    const verifyFn = makeFn('VerifyEvidenceFn', 'pipeline/verify-evidence.ts');
    const persistFn = makeFn('PersistFn', 'pipeline/persist.ts', { timeout: Duration.seconds(60) });
    const markFailedFn = makeFn('MarkFailedFn', 'pipeline/mark-failed.ts');
    const analyzeFn = makeFn('AnalyzeFn', 'analysis/analyze.ts', {
      timeout: Duration.seconds(300),
      memorySize: 1024,
    });
    const remindersFn = makeFn('RemindersFn', 'reminders/handler.ts', { timeout: Duration.seconds(120) });

    // ---- IAM least privilege ---------------------------------------------------
    table.grantReadWriteData(apiFn);
    documentsBucket.grantPut(apiFn);

    documentsBucket.grantRead(validateFn);
    table.grantReadWriteData(validateFn);

    documentsBucket.grantReadWrite(textractFn);
    table.grantReadWriteData(textractFn);
    textractFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: [
          'textract:AnalyzeExpense',
          'textract:StartDocumentTextDetection',
          'textract:GetDocumentTextDetection',
          'textract:DetectDocumentText',
        ],
        resources: ['*'],
      }),
    );

    documentsBucket.grantReadWrite(extractFn);
    table.grantReadWriteData(extractFn);
    extractFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
        resources: ['*'],
      }),
    );

    documentsBucket.grantRead(verifyFn);
    persistFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['dynamodb:PutItem', 'dynamodb:GetItem'], resources: [table.tableArn] }));
    table.grantReadWriteData(persistFn);
    table.grantReadWriteData(markFailedFn);
    table.grantReadWriteData(analyzeFn);
    analyzeFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['bedrock:InvokeModel'],
        resources: ['*'],
      }),
    );
    table.grantReadWriteData(remindersFn);

    // ---- Step Functions workflows ----------------------------------------------
    const aslWithArns = (fileName: string, arns: Record<string, string>) => {
      let text = fs.readFileSync(path.join(LAMBDAS_DIR, 'statemachine', fileName), 'utf8');
      for (const [key, value] of Object.entries(arns)) {
        text = text.split('$' + '{' + key + '}').join(value);
      }
      return sfn.DefinitionBody.fromString(text);
    };

    const processingSm = new sfn.StateMachine(this, 'ProcessingStateMachine', {
      stateMachineName: 'ContractLeakProcessing',
      definitionBody: aslWithArns('processing.asl.json', {
        ValidateLambdaArn: validateFn.functionArn,
        TextractLambdaArn: textractFn.functionArn,
        ExtractLambdaArn: extractFn.functionArn,
        VerifyEvidenceLambdaArn: verifyFn.functionArn,
        PersistLambdaArn: persistFn.functionArn,
        MarkFailedLambdaArn: markFailedFn.functionArn,
      }),
      timeout: Duration.minutes(12),
    });
    const analysisSm = new sfn.StateMachine(this, 'AnalysisStateMachine', {
      stateMachineName: 'ContractLeakAnalysis',
      definitionBody: aslWithArns('analysis.asl.json', {
        AnalyzeLambdaArn: analyzeFn.functionArn,
      }),
      timeout: Duration.minutes(5),
    });
    apiFn.addEnvironment('STATE_MACHINE_ARN', processingSm.stateMachineArn);
    apiFn.addEnvironment('ANALYSIS_STATE_MACHINE_ARN', analysisSm.stateMachineArn);
    processingSm.grantStartExecution(apiFn);
    analysisSm.grantStartExecution(apiFn);

    // ---- Reminders (EventBridge Scheduler → Lambda → SNS) ----------------------
    const reminderTopic = new sns.Topic(this, 'ReminderTopic', { displayName: 'ContractLeak deadline reminders' });
    if (props.reminderEmail) {
      reminderTopic.addSubscription(new subscriptions.EmailSubscription(props.reminderEmail));
    }
    reminderTopic.grantPublish(remindersFn);
    remindersFn.addEnvironment('REMINDER_TOPIC_ARN', reminderTopic.topicArn);

    const schedulerRole = new iam.Role(this, 'ReminderSchedulerRole', {
      assumedBy: new iam.ServicePrincipal('scheduler.amazonaws.com'),
    });
    remindersFn.grantInvoke(schedulerRole);
    new scheduler.CfnSchedule(this, 'DailyReminderSchedule', {
      name: 'contractleak-daily-reminders',
      description: 'Daily ContractLeak deadline check (FR-15)',
      flexibleTimeWindow: { mode: 'OFF' },
      scheduleExpression: 'cron(0 2 * * ? *)', // 02:00 UTC = 07:30 IST
      target: {
        arn: remindersFn.functionArn,
        roleArn: schedulerRole.roleArn,
      },
    });

    // ---- API Gateway HTTP API with Cognito JWT authorizer ----------------------
    const httpApi = new apigwv2.HttpApi(this, 'HttpApi', {
      description: 'ContractLeak API',
      corsPreflight: {
        allowOrigins: allowedOrigins,
        allowHeaders: ['content-type', 'authorization'],
        allowMethods: [apigwv2.CorsHttpMethod.ANY],
      },
    });
    const authorizer = new HttpJwtAuthorizer(
      'CognitoJwtAuthorizer',
      `https://cognito-idp.${this.region}.amazonaws.com/${userPool.userPoolId}`,
      { jwtAudience: [userPoolClient.userPoolClientId] },
    );
    const integration = new HttpLambdaIntegration('ApiIntegration', apiFn);
    const routes: Array<[string, string]> = [
      ['POST', '/documents/presign'],
      ['POST', '/documents/{documentId}/complete'],
      ['GET', '/documents'],
      ['GET', '/documents/{documentId}'],
      ['PUT', '/documents/{documentId}/confirm'],
      ['POST', '/invoices/{invoiceId}/match'],
      ['GET', '/findings'],
      ['GET', '/findings/{findingId}'],
      ['POST', '/findings/{findingId}/lifecycle'],
      ['GET', '/dashboard'],
    ];
    for (const [method, routePath] of routes) {
      httpApi.addRoutes({
        path: routePath,
        methods: [method as apigwv2.HttpMethod],
        integration,
        authorizer,
      });
    }

    // ---- Budget alarm (cost safety) --------------------------------------------
    if (props.budgetEmail) {
      new budgets.CfnBudget(this, 'MonthlyBudget', {
        budget: {
          budgetType: 'COST',
          timeUnit: 'MONTHLY',
          budgetLimit: { amount: props.budgetLimitUsd ?? 50, unit: 'USD' },
        },
        notificationsWithSubscribers: [
          {
            notification: {
              notificationType: 'ACTUAL',
              comparisonOperator: 'GREATER_THAN',
              threshold: 80,
              thresholdType: 'PERCENTAGE',
            },
            subscribers: [{ subscriptionType: 'EMAIL', address: props.budgetEmail }],
          },
          {
            notification: {
              notificationType: 'ACTUAL',
              comparisonOperator: 'GREATER_THAN',
              threshold: 100,
              thresholdType: 'PERCENTAGE',
            },
            subscribers: [{ subscriptionType: 'EMAIL', address: props.budgetEmail }],
          },
        ],
      });
    }

    // ---- Outputs ----------------------------------------------------------------
    new CfnOutput(this, 'ApiUrl', { value: httpApi.apiEndpoint });
    new CfnOutput(this, 'UserPoolId', { value: userPool.userPoolId });
    new CfnOutput(this, 'UserPoolClientId', { value: userPoolClient.userPoolClientId });
    new CfnOutput(this, 'CognitoHostedUiDomain', { value: `${domain.domainName}.auth.${this.region}.amazoncognito.com` });
    new CfnOutput(this, 'DocumentsBucketName', { value: documentsBucket.bucketName });
    new CfnOutput(this, 'TableName', { value: table.tableName });
    new CfnOutput(this, 'ProcessingStateMachineArn', { value: processingSm.stateMachineArn });
    new CfnOutput(this, 'AnalysisStateMachineArn', { value: analysisSm.stateMachineArn });
    new CfnOutput(this, 'ReminderTopicArn', { value: reminderTopic.topicArn });
  }
}
