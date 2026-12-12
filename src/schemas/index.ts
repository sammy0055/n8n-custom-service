// ---------------------------------------------------------
// Schema for ID
// ---------------------------------------------------------
const IDSchema = {
  type: "object",
  title: "ID Schema",
  properties: {
    name: {
      type: "string",
      description: "Full name of the person",
      title: "Full Name",
    },
    issuer: {
      type: "string",
      description: "The state or country issuing the identification.",
      title: "Issuer",
    },
    issue_date: {
      type: "string",
      description: "The issue date for the identification.",
      title: "Issue Date",
    },
    identifier: {
      type: "string",
      description:
        "The unique identifier such as a drivers license number or passport number",
      title: "Identifier",
    },
  },
  required: ["name", "issuer", "issue_date", "identifier"],
};

// ---------------------------------------------------------
// Schema for W2
// ---------------------------------------------------------
const W2Schema = {
  type: "object",
  title: "W2 Schema",
  properties: {
    employee_name: {
      type: "string",
      description: "The name of the employee.",
      title: "Employee Name",
    },
    employer_name: {
      type: "string",
      description: "The name of the employer organization issuing the W2.",
      title: "Employer Name",
    },
    w2_year: {
      type: "integer",
      description: "The year of the W2 form.",
      title: "W2 Year",
    },
    wages_box_1: {
      type: "number",
      description: "The total wages shown in box 1 of the form",
      title: "Box 1",
    },
  },
  required: ["employee_name", "employer_name", "w2_year", "wages_box_1"],
};

// ---------------------------------------------------------
// Schema for Pay Stubs
// ---------------------------------------------------------
const PaymentStubSchema = {
  type: "object",
  title: "Payment Stub Schema",
  properties: {
    employee_name: {
      type: "string",
      description: "The name of the employee.",
      title: "Employee Name",
    },
    employer_name: {
      type: "string",
      description: "The name of the employer organization.",
      title: "Employer Name",
    },
    pay_period: {
      type: "string",
      description: "The pay period for the stub.",
      title: "Pay Period",
    },
    gross_pay: {
      type: "number",
      description: "The gross pay amount.",
      title: "Gross Pay",
    },
    net_pay: {
      type: "number",
      description: "The net pay amount after deductions.",
      title: "Net Pay",
    },
  },
  required: [
    "employee_name",
    "employer_name",
    "pay_period",
    "gross_pay",
    "net_pay",
  ],
};

// ---------------------------------------------------------
// Schema for Bank Statements
// ---------------------------------------------------------
const BankStatementSchema = {
  type: "object",
  title: "Bank Statement Schema",
  properties: {
    account_owner: {
      type: "string",
      description: "The name of the account owner(s).",
      title: "Account Owner",
    },
    bank_name: {
      type: "string",
      description: "The name of the bank.",
      title: "Bank Name",
    },
    account_number: {
      type: "string",
      description: "The bank account number.",
      title: "Account Number",
    },
    end_date: {
      type: "string",
      description: "The ending date for the statement.",
      title: "End Date",
    },
    balance: {
      type: "number",
      description: "The current balance of the bank account.",
      title: "Bank Balance",
    },
  },
  required: [
    "account_owner",
    "bank_name",
    "account_number",
    "end_date",
    "balance",
  ],
};

// ---------------------------------------------------------
// Schema for Investment Statements
// ---------------------------------------------------------
const InvestmentStatementSchema = {
  type: "object",
  title: "Investment Statement Schema",
  properties: {
    account_owner: {
      type: "string",
      description: "The name of the account owner(s).",
      title: "Account Owner",
    },
    institution_name: {
      type: "string",
      description: "The name of the financial institution.",
      title: "Institution Name",
    },
    investment_year: {
      type: "integer",
      description: "The year of the investment statement.",
      title: "Investment Year",
    },
    investment_value: {
      type: "number",
      description:
        "The total value of the account as of the statement end date.",
      title: "Investment Balance",
    },
  },
  required: [
    "account_owner",
    "institution_name",
    "investment_year",
    "investment_value",
  ],
};

// ---------------------------------------------------------
// Map document types to their corresponding schemas
// ---------------------------------------------------------
export const schemaPerDocType = {
  bank_statement: BankStatementSchema,
  investment_statement: InvestmentStatementSchema,
  pay_stub: PaymentStubSchema,
  ID: IDSchema,
  W2: W2Schema,
};

export const docTypeJsonSchema = {
  "type": "object",
  "properties": {
    "type": {
      "type": "string",
      "enum": [
        "ID",
        "W2",
        "pay_stub",
        "bank_statement",
        "investment_statement"
      ],
      "description": "The type of document being analyzed."
    }
  }
}