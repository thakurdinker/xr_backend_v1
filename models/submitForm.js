const mongoose = require("mongoose");

const contactSchema = new mongoose.Schema(
  {
    firstname: {
      type: String,
      maxlength: 30,
    },
    lastname: {
      type: String,
      maxlength: 30,
    },
    email: {
      type: String,
      // match: /^[\w-\.]+@([\w-]+\.)+[\w-]{2,4}$/
    },
    phone: {
      type: String,
      // match: /^[0-9]{10,15}$/
    },
    message: {
      type: String,
      maxlength: 500,
    },
    pageUrl: {
      type: String,
      default: "https://www.xrealty.ae",
    },
    ipAddress: {
      type: String,
      default: "",
    },
    resumeUrl: {
      type: String,
      default: "",
    },
    original_fileName: {
      type: String,
      default: "",
    },
    resume_fileName: {
      type: String,
      default: "",
    },
    budget: {
      type: String,
      default: "",
    },
    // Ad attribution sent by the website (see schemaValidation/submitForm.js).
    // Kept with the lead so a later CRM stage (qualified, viewing booked) can
    // still be reported to OpenAI against the original ad click.
    eventId: {
      type: String,
      default: "",
    },
    oppref: {
      type: String,
      default: "",
    },
    obref: {
      type: String,
      default: "",
    },
    adConsent: {
      type: Boolean,
    },
  },
  {
    timestamps: true,
  },
  { timestamps: true, toJSON: { virtuals: true }, toObject: { virtuals: true } }
);

const Contact = mongoose.model("Contact", contactSchema);

module.exports = Contact;
